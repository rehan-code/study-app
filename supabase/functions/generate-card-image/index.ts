import { z } from 'npm:zod@4';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import { imageMediaType, toBase64 } from '../_shared/base64.ts';
import {
  FAL_CUTOUT_MODEL,
  falCutoutRequestBody,
  falImageRequestBody,
} from '../_shared/fal-request.ts';
import {
  errorResponse,
  fetchWithTimeout,
  handleOptions,
  HttpError,
  jsonResponse,
} from '../_shared/http.ts';
import { clientFromRequest } from '../_shared/supabase.ts';

const DEFAULT_FAL_MODEL = 'fal-ai/flux/schnell';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
// A few yes/no questions about one small picture, so the cheapest vision
// model is plenty and keeps the retry loop fast.
const DEFAULT_CHECK_MODEL = 'claude-haiku-4-5-20251001';
// One short sentence of scene per card; a fast model keeps bulk generation
// after a scan quick, and IMAGE_SCENE_MODEL can raise it if scenes read flat.
const DEFAULT_SCENE_MODEL = 'claude-haiku-4-5-20251001';
const CARD_IMAGES_BUCKET = 'card-images';
// Never await fal.ai indefinitely; a hung call should fail this request
// instead of holding the function until the runtime kills it.
const FAL_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 60_000;
const SCENE_TIMEOUT_MS = 30_000;
const CUTOUT_TIMEOUT_MS = 60_000;
// Each attempt writes a scene, draws it and checks it; only the accepted
// picture is cut out. Four because image models often slip on eyes, and a
// card left without a picture is the cost of running out.
const MAX_ATTEMPTS = 4;
const CHECK_TOOL_NAME = 'report_image_problems';
const SCENE_TOOL_NAME = 'describe_scene';

// The idea is the learner's own words for the picture they want, typed on the
// card. It is capped because it is pasted into the scene writer's prompt.
const MAX_IDEA_LENGTH = 300;

const requestSchema = z.object({
  cardId: z.uuid(),
  idea: z.string().trim().max(MAX_IDEA_LENGTH).optional(),
});

const cardRecordSchema = z.object({
  id: z.string(),
  type: z.enum(['vocab', 'verb', 'phrase']),
  meaning: z.string(),
  // Vocab and phrase cards keep the word in `arabic`, verbs in `past`.
  fields: z.object({ arabic: z.string().nullish(), past: z.string().nullish() }),
});

type CardRecord = z.infer<typeof cardRecordSchema>;

const falResponseSchema = z.object({
  images: z.array(z.object({ url: z.string() })).min(1),
});

const cutoutResponseSchema = z.object({ image: z.object({ url: z.string() }) });

const checkResultSchema = z.object({
  hasDetailedEyes: z.boolean(),
  hasUncoveredFemale: z.boolean(),
  note: z.string(),
});

type CheckResult = z.infer<typeof checkResultSchema>;

const sceneResultSchema = z.object({
  scene: z.string().trim().min(1).max(600),
  hasCharacters: z.boolean(),
});

interface Scene {
  text: string;
  /** Whether a man, boy, woman or girl is in it; only then does the prompt describe characters. */
  hasCharacters: boolean;
}

const anthropicMessageSchema = z.object({ content: z.array(z.unknown()) });

const toolUseBlockSchema = z.object({ type: z.literal('tool_use'), input: z.unknown() });

interface DownloadedImage {
  bytes: ArrayBuffer;
  mediaType: string;
}

interface GeneratedImage extends DownloadedImage {
  /** fal.ai's hosted copy, which the cutout model reads directly. */
  url: string;
}

const KIND_LABELS: Record<CardRecord['type'], string> = {
  vocab: 'noun or adjective',
  verb: 'verb',
  phrase: 'phrase or expression',
};

interface Palette {
  colours: string;
}

/**
 * One is picked at random per image. A single fixed palette made every card
 * look alike, and left to choose freely the scene writer settles on the same
 * few colours each time, so the variety has to come from outside the model.
 * Each set is bright pastels that blend into one another, for the soft
 * gradients of toy-like 3D games. There is no background colour: the backdrop
 * is always plain grey and is cut away before the picture is saved.
 */
const DEFAULT_PALETTE: Palette = { colours: 'coral pink, peach and butter yellow' };
const PALETTES: readonly Palette[] = [
  DEFAULT_PALETTE,
  { colours: 'mint green, aqua and lilac' },
  { colours: 'lavender, periwinkle blue and rose pink' },
  { colours: 'tangerine, bubblegum pink and sunny yellow' },
  { colours: 'turquoise, sky blue and lemon yellow' },
  { colours: 'lime green, teal and soft orange' },
  { colours: 'violet, hot pink and sky blue' },
  { colours: 'apricot, seafoam green and cream' },
  { colours: 'cherry red, sunset orange and gold' },
  { colours: 'cobalt blue, aqua and coral' },
];

function pickPalette(): Palette {
  return PALETTES[Math.floor(Math.random() * PALETTES.length)] ?? DEFAULT_PALETTE;
}

/**
 * The scene goes straight into the image prompt, and the image model draws
 * whatever it reads, so women stay out of the style text: the scene names every character
 * explicitly, so a woman only reaches the prompt when the meaning needs one,
 * already described in a hijab.
 */
const SCENE_INSTRUCTION = [
  'You describe the picture on an Arabic vocabulary flashcard. An illustrator will draw',
  'exactly what you write, and a learner should be able to guess the meaning from the picture',
  'alone.',
  '',
  'Describe one concrete picture that shows the meaning unmistakably:',
  '- Verbs: a man or boy caught in the middle of doing the action, with a clear pose and',
  '  whatever he acts on. For an abstract verb, pick the everyday situation where the action',
  '  is most visible, and show its effect on another person or thing.',
  '- Nouns: the thing itself, on its own, with nobody holding, wearing or using it. A body',
  '  part is drawn by itself: a foot is just a foot, an eye just an eye, never a whole person',
  '  showing it. Only an abstract noun (friendship, patience, a job) needs people, in the',
  '  situation that embodies it.',
  '- Adjectives: a thing that plainly has the quality, ideally beside a contrast. Use a',
  '  character only when the quality belongs to people (tall, tired, generous).',
  '- Phrases and expressions: the social moment where someone would say it, carried by',
  '  posture and gesture.',
  'When the meaning lists several senses, draw the most picturable one, using the Arabic word',
  'to tell which sense is meant. Show an animal only when the word itself is an animal.',
  '',
  'Composition: the picture is cut out and placed straight onto the card, so there is no',
  'surrounding scenery at all: no sky, walls, floor or horizon.',
  '- Most words: only the subject, alone. A ball is just the ball; a verb is the man or boy',
  '  and the one thing he acts on.',
  '- Only when the meaning needs a place (a market, a kitchen, a street), stand the scene on a',
  '  small floating base, like a chunky rounded tile or a tiny island from a toy diorama,',
  '  carrying just the few props that show the place.',
  '',
  'Characters, only when the rules above call for one (most nouns have none):',
  '- Every character is a man or a boy, and you say so ("a man", "a boy", "two men"), never',
  '  "a person", "someone" or "people".',
  '- Include a woman or girl only when the meaning cannot be shown without one (sister,',
  '  mother, bride, speaking to a woman). Describe her wearing a hijab that covers all of her',
  '  hair, and a long loose dress or abaya.',
  '- Every character is drawn with a blank face, so feelings must come through posture and',
  '  gesture: shoulders, arms, hands, head tilt, how they stand or sit. Never describe eyes,',
  '  mouths, smiles, frowns, tears or any other facial expression.',
  '',
  'Colours:',
  '- Name the colour of each main thing: clothes, key objects, furniture, and the base when',
  '  there is one.',
  '- Anything with a well-known natural colour keeps it (a yellow banana, a green tree, brown',
  '  bread).',
  '- Take every other colour from the palette given below, so the picture feels bright,',
  '  playful and varied rather than brown and beige.',
  '',
  'Keep it simple: at most two characters and a few props, in under 45 words of plain visual',
  'description in the present tense, written to follow "an illustration of" (so it starts',
  'like "a red ball..." or "a boy kneeling..."). Describe only what is seen, never the word or',
  'its meaning, and never mention a background, not even to say there is none.',
  '',
  'Set hasCharacters to true when the scene has any man, boy, woman or girl in it, and to',
  'false when it has none.',
  '',
  `Call ${SCENE_TOOL_NAME} exactly once.`,
].join('\n');

const SCENE_TOOL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['scene', 'hasCharacters'],
  properties: {
    scene: { type: 'string' },
    hasCharacters: { type: 'boolean' },
  },
} as const;

/**
 * The learner's idea goes to the scene writer rather than straight into the
 * image prompt, so the picture they asked for still comes out in the card
 * style and inside the character rules: a woman they mention is drawn in a
 * hijab, faces stay blank, and there is no scenery around the subject.
 */
function sceneRequest(
  card: CardRecord,
  palette: Palette,
  idea: string | null,
  rejectedNotes: readonly string[],
): string {
  const lines = [SCENE_INSTRUCTION, ''];
  const arabic = (card.fields.arabic ?? card.fields.past)?.trim();
  if (arabic) {
    lines.push(`Arabic: ${arabic}`);
  }
  lines.push(
    `Kind: ${KIND_LABELS[card.type]}`,
    `Meaning: ${card.meaning.trim()}`,
    `Palette: ${palette.colours}`,
  );
  if (idea !== null) {
    lines.push(
      '',
      `The learner has asked for this picture: "${idea}"`,
      'Draw what they describe instead of choosing your own scene, as long as it still shows',
      'the meaning. Keep every rule above while doing so: the composition, the character',
      'rules (a woman or girl they mention wears a hijab and a long loose dress; every face is',
      'blank) and the colours.',
    );
  }
  if (rejectedNotes.length > 0) {
    lines.push(
      '',
      'Earlier pictures for this card had to be thrown away',
      `(${rejectedNotes.join('; ')}). Choose a scene that avoids whatever caused that: use men`,
      'or boys wherever a woman is not essential.',
    );
  }
  return lines.join('\n');
}

/**
 * The style never names women, for the same reason as the scene: whatever the
 * image model reads, it draws. It states the wanted result positively instead
 * (featureless faces). The look is toy-like 3D with
 * the clean geometry and pastel gradients of minimalist isometric art. The
 * subject stands alone on a plain grey backdrop so the cutout step can lift it
 * off cleanly; grey rather than white keeps light pastel and white subjects
 * distinct from it. The scene still names characters and poses explicitly,
 * because an old "one central subject, rounded shapes" wording with no scene
 * turned most verbs into coloured blobs. The faceless-character lines go in
 * only when the scene has a character: sent with every prompt, they had the
 * model add a person to plain objects, like a boy holding up his foot for
 * "foot". Nothing here asks for plain, unmarked surfaces any more: that was a
 * guard against FLUX's garbled lettering, and it would blank a book's pages.
 */
function buildPrompt(scene: Scene, palette: Palette): string {
  const lines = [
    `A cute, playful stylized 3D illustration of ${scene.text}.`,
    'Soft, rounded, chunky toy-like forms with smooth matte surfaces like vinyl toys, gentle',
    'studio lighting and soft shading, and the clean, simple geometric shapes of minimalist',
    'isometric art, seen from slightly above.',
  ];
  if (scene.hasCharacters) {
    lines.push(
      'Faceless characters in a minimalist faceless style: every face is a smooth, blank,',
      'featureless shape of plain skin tone, and feelings come across through posture, gesture',
      'and body language alone. Modest, loose clothing.',
    );
  }
  lines.push(
    `Vibrant pastel colours led by ${palette.colours}, blending in soft gradients.`,
    'The subject is centred and fills most of the picture, alone on a plain, flat light grey',
    'backdrop.',
  );
  return lines.join(' ');
}

/**
 * Guesses whether a learner's idea puts a person in the picture, only for the
 * fallback when the scene writer could not run and nothing else can say.
 */
const CHARACTER_WORDS =
  /\b(man|men|boy|boys|woman|women|girl|girls|person|people|child|children|kid|kids|someone|teacher|student|father|mother|friend|friends)\b/i;

/** Used when no scene could be written, so the card still gets a picture. */
function fallbackScene(card: CardRecord, idea: string | null): Scene {
  if (idea !== null) {
    return { text: idea.replace(/\.+$/, ''), hasCharacters: CHARACTER_WORDS.test(idea) };
  }
  const meaning = card.meaning.trim();
  if (card.type === 'verb') {
    return { text: `a man in the middle of the action ${meaning}`, hasCharacters: true };
  }
  if (card.type === 'phrase') {
    return { text: `a clear everyday moment showing ${meaning}`, hasCharacters: true };
  }
  return { text: meaning.toLowerCase(), hasCharacters: false };
}

/**
 * FLUX nearly always puts at least a dot for eyes on a face, however firmly
 * the prompt asks for blank ones, and a retry cannot change that: the note
 * goes to the scene writer, which never mentions faces anyway. Rejecting any
 * mark on a face therefore threw away every picture with a person in it, so
 * only detailed eyes break the rule, and doubt about eyes resolves to keeping
 * the picture.
 */
const CHECK_INSTRUCTION = [
  'Check this flashcard illustration against two rules.',
  '',
  '1. hasDetailedEyes: any person has detailed eyes. Simple eyes are fine: a plain dot, a',
  'small solid oval, or a single short line or curve for a closed eye. Detailed eyes are',
  'anything more: a white eye with an iris or pupil inside it, eyelashes, highlights or',
  'sparkles, or outlined, almond-shaped or cartoon-style eyes. Only the eyes matter here:',
  'eyebrows, a nose, a mouth or cheek blush do not break this rule.',
  '',
  '2. hasUncoveredFemale: any woman or girl shows her hair. Every female character must wear',
  'a hijab or headscarf that covers all of her hair. Judge by the whole figure (dress, long',
  'hair, earrings, hair ties), not only the face.',
  '',
  'When you are unsure whether there is an uncovered woman, answer that there is.',
  'When you are unsure whether eyes are detailed or simple, answer that they are simple.',
  '',
  `Call ${CHECK_TOOL_NAME} exactly once. Keep "note" to a few words naming each problem and`,
  'where it is (e.g. "detailed eyes on the boy; woman at left without headscarf"), or "none"',
  'when the picture is clean.',
].join('\n');

const CHECK_TOOL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['hasDetailedEyes', 'hasUncoveredFemale', 'note'],
  properties: {
    hasDetailedEyes: { type: 'boolean' },
    hasUncoveredFemale: { type: 'boolean' },
    note: { type: 'string' },
  },
} as const;

function breaksARule(check: CheckResult): boolean {
  return check.hasDetailedEyes || check.hasUncoveredFemale;
}

function mapFalError(status: number): HttpError {
  if (status === 401 || status === 403) {
    return new HttpError('The image service rejected the API key. Update the FAL_KEY secret.', 500);
  }
  if (status === 429) {
    return new HttpError('The image service is busy right now. Wait a minute and try again.', 503);
  }
  return new HttpError("Couldn't generate an image. Try again.", 502);
}

async function generateImage(prompt: string): Promise<GeneratedImage> {
  const falKey = Deno.env.get('FAL_KEY');
  if (!falKey) {
    throw new HttpError("Image generation isn't set up yet. Add the FAL_KEY secret.", 500);
  }
  const model = Deno.env.get('FAL_MODEL') ?? DEFAULT_FAL_MODEL;
  const response = await fetchWithTimeout(
    `https://fal.run/${model}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Key ${falKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(falImageRequestBody(model, prompt)),
    },
    FAL_TIMEOUT_MS,
    new HttpError('The image service took too long. Try again.', 504),
  );
  if (!response.ok) {
    console.error('generate-card-image: fal.ai error', {
      status: response.status,
      body: await response.text(),
    });
    throw mapFalError(response.status);
  }
  const parsed = falResponseSchema.safeParse(await response.json());
  if (!parsed.success) {
    console.error('generate-card-image: unexpected fal.ai response shape', parsed.error);
    throw new HttpError("Couldn't generate an image. Try again.", 502);
  }
  const first = parsed.data.images[0];
  if (!first) {
    throw new HttpError("Couldn't generate an image. Try again.", 502);
  }
  return { ...(await downloadImage(first.url)), url: first.url };
}

async function downloadImage(url: string): Promise<DownloadedImage> {
  const response = await fetchWithTimeout(
    url,
    {},
    FAL_TIMEOUT_MS,
    new HttpError("Couldn't download the generated image. Try again.", 504),
  );
  if (!response.ok) {
    console.error('generate-card-image: image download failed', { status: response.status });
    throw new HttpError("Couldn't download the generated image. Try again.", 502);
  }
  return {
    bytes: await response.arrayBuffer(),
    mediaType: imageMediaType(response.headers.get('content-type')),
  };
}

/**
 * Lifts the accepted picture off its plain backdrop into a transparent PNG, so
 * the subject sits straight on the card instead of inside a rectangle. Returns
 * null when the cutout fails; the card then keeps the picture on its backdrop,
 * because a framed picture beats none.
 */
async function cutOut(image: GeneratedImage): Promise<GeneratedImage | null> {
  const falKey = Deno.env.get('FAL_KEY');
  if (!falKey) {
    return null;
  }
  try {
    const response = await fetchWithTimeout(
      `https://fal.run/${FAL_CUTOUT_MODEL}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Key ${falKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(falCutoutRequestBody(image.url)),
      },
      CUTOUT_TIMEOUT_MS,
      new HttpError('The cutout took too long.', 504),
    );
    if (!response.ok) {
      console.error('generate-card-image: cutout rejected', {
        status: response.status,
        body: await response.text(),
      });
      return null;
    }
    const parsed = cutoutResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error('generate-card-image: unexpected cutout response', parsed.error);
      return null;
    }
    const url = parsed.data.image.url;
    return { ...(await downloadImage(url)), url };
  } catch (error) {
    console.error('generate-card-image: cutout failed', error);
    return null;
  }
}

interface ClaudeToolCall {
  /** Names the call in logs, e.g. "image check". */
  label: string;
  model: string;
  maxTokens: number;
  timeoutMs: number;
  tool: { name: string; description: string; input_schema: unknown };
  content: unknown[];
}

/**
 * Runs one forced tool call and returns the tool input, or null when the call
 * could not run at all (no key, upstream error, unexpected shape). Every null
 * is logged so a silently broken step is visible; callers decide what a null
 * means for them.
 */
async function callClaudeTool(call: ClaudeToolCall): Promise<unknown> {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    console.error(`generate-card-image: ANTHROPIC_API_KEY missing, skipping ${call.label}`);
    return null;
  }
  try {
    const response = await fetchWithTimeout(
      ANTHROPIC_URL,
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: call.model,
          max_tokens: call.maxTokens,
          tools: [call.tool],
          tool_choice: { type: 'tool', name: call.tool.name },
          messages: [{ role: 'user', content: call.content }],
        }),
      },
      call.timeoutMs,
      new HttpError(`The ${call.label} took too long.`, 504),
    );
    if (!response.ok) {
      console.error(`generate-card-image: ${call.label} rejected`, {
        status: response.status,
        body: await response.text(),
      });
      return null;
    }
    const message = anthropicMessageSchema.safeParse(await response.json());
    if (!message.success) {
      console.error(`generate-card-image: unexpected ${call.label} response`, message.error);
      return null;
    }
    for (const block of message.data.content) {
      const toolUse = toolUseBlockSchema.safeParse(block);
      if (toolUse.success) {
        return toolUse.data.input;
      }
    }
    console.error(`generate-card-image: no tool_use block in ${call.label} response`);
    return null;
  } catch (error) {
    console.error(`generate-card-image: ${call.label} failed`, error);
    return null;
  }
}

/**
 * Asks Claude for the concrete moment to draw. Returns null when no scene
 * could be written; the caller then falls back to a plain scene built from the
 * meaning, because a card with a weaker picture beats a card with none.
 */
async function writeScene(
  card: CardRecord,
  palette: Palette,
  idea: string | null,
  rejectedNotes: readonly string[],
): Promise<Scene | null> {
  const input = await callClaudeTool({
    label: 'scene writer',
    model: Deno.env.get('IMAGE_SCENE_MODEL') ?? DEFAULT_SCENE_MODEL,
    maxTokens: 400,
    timeoutMs: SCENE_TIMEOUT_MS,
    tool: {
      name: SCENE_TOOL_NAME,
      description: 'Give the one scene the illustrator should draw for this flashcard.',
      input_schema: SCENE_TOOL_SCHEMA,
    },
    content: [{ type: 'text', text: sceneRequest(card, palette, idea, rejectedNotes) }],
  });
  if (input === null) {
    return null;
  }
  const result = sceneResultSchema.safeParse(input);
  if (!result.success) {
    console.error('generate-card-image: scene writer tool input invalid', result.error);
    return null;
  }
  return {
    text: result.data.scene.replace(/\.+$/, ''),
    hasCharacters: result.data.hasCharacters,
  };
}

/**
 * Asks Claude whether the picture breaks any card-image rule (detailed eyes,
 * an uncovered woman). Returns null when the check could not run: the caller
 * then keeps the image rather than leaving the card blank, because an
 * unverified picture from the current prompt is still the normal case, not a
 * failure.
 */
async function checkImage(image: GeneratedImage): Promise<CheckResult | null> {
  const input = await callClaudeTool({
    label: 'image check',
    model: Deno.env.get('IMAGE_CHECK_MODEL') ?? DEFAULT_CHECK_MODEL,
    maxTokens: 256,
    timeoutMs: CHECK_TIMEOUT_MS,
    tool: {
      name: CHECK_TOOL_NAME,
      description: 'Report which card-image rules the illustration breaks.',
      input_schema: CHECK_TOOL_SCHEMA,
    },
    content: [
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: image.mediaType,
          data: toBase64(new Uint8Array(image.bytes)),
        },
      },
      { type: 'text', text: CHECK_INSTRUCTION },
    ],
  });
  if (input === null) {
    return null;
  }
  const result = checkResultSchema.safeParse(input);
  if (!result.success) {
    console.error('generate-card-image: image check tool input invalid', result.error);
    return null;
  }
  return result.data;
}

/**
 * Generates until the picture passes the check. Image models add detailed
 * eyes often enough that the prompt alone cannot guarantee a clean image, so
 * every attempt is checked and a failing one is thrown away. Each retry asks
 * for a fresh scene and tells the scene writer what went wrong last time, so
 * the next picture swaps a woman for a man instead of re-rolling the same
 * composition. fal.ai failures
 * propagate immediately: only a broken rule drives a retry.
 */
async function generateCleanImage(card: CardRecord, idea: string | null): Promise<GeneratedImage> {
  const palette = pickPalette();
  const rejectedNotes: string[] = [];
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const scene =
      (await writeScene(card, palette, idea, rejectedNotes)) ?? fallbackScene(card, idea);
    const image = await generateImage(buildPrompt(scene, palette));
    const check = await checkImage(image);
    if (!check || !breaksARule(check)) {
      console.log('generate-card-image: drew', { cardId: card.id, attempt, idea, scene });
      return image;
    }
    console.warn('generate-card-image: discarded an image that broke a rule', {
      attempt,
      scene,
      check,
    });
    rejectedNotes.push(check.note);
  }
  throw new HttpError("Couldn't make a clean image for this card. Try again.", 502);
}

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) {
    return preflight;
  }
  if (req.method !== 'POST') {
    return errorResponse('Method not allowed.', 405);
  }

  let supabase: SupabaseClient;
  try {
    supabase = clientFromRequest(req);
  } catch (error) {
    console.error('generate-card-image: client setup failed', error);
    return errorResponse('The server is not configured correctly.', 500);
  }

  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user) {
    return errorResponse('Sign in to generate images.', 401);
  }
  const userId = auth.user.id;

  const body = await req.json().catch(() => null);
  const parsedBody = requestSchema.safeParse(body);
  if (!parsedBody.success) {
    return errorResponse('A valid card id is required.', 400);
  }
  const { cardId } = parsedBody.data;
  // The app sends the field as typed; a blank one means the usual picture.
  const idea = parsedBody.data.idea ? parsedBody.data.idea : null;

  const { data: cardRow, error: cardError } = await supabase
    .from('cards')
    .select('id, type, meaning, fields')
    .eq('id', cardId)
    .maybeSingle();
  if (cardError) {
    console.error('generate-card-image: card lookup failed', cardError);
    return errorResponse("Couldn't load that card. Try again.", 500);
  }
  if (!cardRow) {
    return errorResponse('Card not found.', 404);
  }
  const card = cardRecordSchema.safeParse(cardRow);
  if (!card.success) {
    console.error('generate-card-image: card row failed validation', card.error);
    return errorResponse("Couldn't load that card. Try again.", 500);
  }
  if (card.data.meaning.trim().length === 0) {
    return errorResponse('Add a meaning to this card before generating an image.', 400);
  }

  try {
    const accepted = await generateCleanImage(card.data, idea);
    const image = (await cutOut(accepted)) ?? accepted;
    // A transparent PNG keeps the .jpg name on purpose: the installed app and
    // any study session in progress hold this path, and storage serves each
    // upload with its own content type, so the name never has to match.
    const path = `${userId}/${cardId}.jpg`;
    const { error: uploadError } = await supabase.storage
      .from(CARD_IMAGES_BUCKET)
      .upload(path, image.bytes, { contentType: image.mediaType, upsert: true });
    if (uploadError) {
      console.error('generate-card-image: upload failed', uploadError);
      throw new HttpError("Couldn't save the image. Try again.", 500);
    }
    const { error: updateError } = await supabase
      .from('cards')
      .update({ ai_image_path: path })
      .eq('id', cardId);
    if (updateError) {
      console.error('generate-card-image: card update failed', updateError);
      throw new HttpError("Couldn't attach the image to the card. Try again.", 500);
    }
    return jsonResponse({ path });
  } catch (error) {
    if (error instanceof HttpError) {
      return errorResponse(error.message, error.status);
    }
    console.error('generate-card-image: unexpected failure', error);
    return errorResponse("Couldn't generate an image. Try again.", 500);
  }
});
