import { z } from 'npm:zod@4';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import {
  errorResponse,
  fetchWithTimeout,
  handleOptions,
  HttpError,
  jsonResponse,
} from '../_shared/http.ts';
import { PARSED_FIELD_KEYS } from '../_shared/parsed-scan-contract.ts';
import { clientFromRequest } from '../_shared/supabase.ts';
import { hasArabicForm, mergeFilledWord, type FilledWord } from '../_shared/word-fill.ts';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
// A refused request is re-run on another model inside the same call.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
// Broken plurals and masdars are irregular and have to be known, not derived,
// so this uses the strongest model; one short JSON answer keeps it cheap.
const MODEL = 'claude-opus-5-5';
const EFFORT = 'medium';
const MAX_OUTPUT_TOKENS = 16000;
// The learner is waiting on a button, so a hung call must fail rather than
// hold the request until the runtime kills it.
const ANTHROPIC_TIMEOUT_MS = 90_000;

const GENERIC_ERROR = "Couldn't fill in that word. Try again.";

// One word's forms are short; the caps keep the prompt small whatever is sent.
const MAX_FORM_LENGTH = 80;
const MAX_MEANING_LENGTH = 200;

const FILLABLE_TYPES = ['vocab', 'verb'] as const;
type FillableType = (typeof FILLABLE_TYPES)[number];

const FORM_KEYS: Record<FillableType, readonly string[]> = {
  vocab: PARSED_FIELD_KEYS.nouns,
  verb: PARSED_FIELD_KEYS.verbs,
};

const requestSchema = z.object({
  type: z.enum(FILLABLE_TYPES),
  fields: z.record(z.string(), z.string().max(MAX_FORM_LENGTH)),
  meaning: z.string().max(MAX_MEANING_LENGTH),
});

const anthropicMessageSchema = z.object({
  stop_reason: z.string().nullable(),
  content: z.array(z.unknown()),
});

const textBlockSchema = z.object({ type: z.literal('text'), text: z.string() });

const proposalSchema = z.object({
  recognized: z.boolean(),
  fields: z.record(z.string(), z.string()),
  meaning: z.string(),
});

type Proposal = z.infer<typeof proposalSchema>;

/**
 * What each field holds, with an example from the same word so the model sees
 * the harakat expected on every form, final vowel included, as the workbook
 * prints them.
 */
const FIELD_GUIDES: Record<FillableType, string> = {
  verb: [
    'The word is a verb. Its fields:',
    '- past: past tense, third person masculine singular (الماضي), e.g. كَتَبَ',
    '- preposition: the preposition this verb takes in the given meaning (الحرف), e.g. عَلَى, إِلَى, فِي, عَنْ, or a one-letter one written with a tatweel: بِـ, لِـ. Empty when the verb takes none in this meaning.',
    '- present: present tense, third person masculine singular (المضارع), e.g. يَكْتُبُ',
    '- imperative: command, second person masculine singular (الأمر), e.g. اُكْتُبْ',
    '- masdar: the verbal noun in most common use (المصدر), e.g. كِتَابَةٌ',
    '- activeParticiple: the active participle (اسم الفاعل), e.g. كَاتِبٌ',
    '- passiveParticiple: the passive participle (اسم المفعول), e.g. مَكْتُوبٌ. For a verb used with a preposition, write it without the preposition: مَحْصُولٌ for حَصَلَ عَلَى.',
  ].join('\n'),
  vocab: [
    'The word is a noun or an adjective. Its fields:',
    '- arabic: the singular (المفرد), e.g. كِتَابٌ. For an adjective, keep the gender the learner gave, masculine when they gave none.',
    '- plural1: the plural in most common use (الجمع الأول), e.g. كُتُبٌ',
    '- plural2: a second plural in common use (الجمع الثاني), empty when there is none',
    '- synonym: a close synonym in common use (المرادف), empty when there is none',
    '- synonymPlural: the plural of that synonym, empty when the synonym is empty or has no plural',
    '- antonym: the opposite (المضاد), only when the word has a clear one, else empty',
    '- antonymPlural: the plural of that opposite, empty when the opposite is empty or has no plural',
  ].join('\n'),
};

function buildInstruction(type: FillableType): string {
  return [
    "You complete entries in an Arabic learner's vocabulary notebook (Modern Standard Arabic). The learner knows one or more forms of a word and needs the rest of its forms written out.",
    '',
    FIELD_GUIDES[type],
    '',
    'Rules:',
    '- Work out which word the learner means from the forms they gave and the English meaning, if any. Every form you write belongs to that one word, in that one meaning.',
    '- Return every field. For a field the learner filled in, return their form written with full, correct harakat, keeping its letters exactly as they typed them, even if you think the letters are wrong.',
    '- Write every form with full harakat, the final vowel included: tanween on an indefinite noun, masdar or participle, fatha at the end of a past tense verb, damma at the end of a present tense verb, sukun on a command.',
    '- Use ordinary Arabic letters only.',
    '- Leave a field as an empty string when the form does not exist or is not in common use. Never invent one.',
    '- meaning: a short English gloss as a vocabulary list gives it, like "to write" for a verb or "book" for a noun. When the learner gave a meaning, return theirs unchanged.',
    '- Set recognized to false, and leave every other field empty, when the forms given are not a real Arabic word or cannot all belong to one word. Otherwise set it to true.',
  ].join('\n');
}

/** Structured output: every field present, blanks as "", so the answer always parses. */
function buildOutputSchema(type: FillableType): Record<string, unknown> {
  const keys = [...FORM_KEYS[type]];
  const fieldProperties: Record<string, unknown> = {};
  for (const key of keys) {
    fieldProperties[key] = { type: 'string' };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['recognized', 'fields', 'meaning'],
    properties: {
      recognized: { type: 'boolean' },
      fields: {
        type: 'object',
        additionalProperties: false,
        required: keys,
        properties: fieldProperties,
      },
      meaning: { type: 'string' },
    },
  };
}

function mapAnthropicError(status: number): HttpError {
  if (status === 401 || status === 403) {
    return new HttpError('The AI key was rejected. Update the ANTHROPIC_API_KEY secret.', 500);
  }
  if (status === 429 || status === 529) {
    return new HttpError('The AI service is busy right now. Wait a minute and try again.', 503);
  }
  return new HttpError(GENERIC_ERROR, 502);
}

async function requestProposal(
  type: FillableType,
  given: Record<string, string>,
  meaning: string,
): Promise<Proposal> {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    throw new HttpError("Autofill isn't set up yet. Add the ANTHROPIC_API_KEY secret.", 500);
  }
  const learnerEntry = JSON.stringify({ fields: given, meaning });
  const response = await fetchWithTimeout(
    ANTHROPIC_URL,
    {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-beta': FALLBACK_BETA,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        fallbacks: 'default',
        output_config: {
          effort: EFFORT,
          format: { type: 'json_schema', schema: buildOutputSchema(type) },
        },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: buildInstruction(type) },
              { type: 'text', text: `The learner's entry, blank fields as "":\n${learnerEntry}` },
            ],
          },
        ],
      }),
    },
    ANTHROPIC_TIMEOUT_MS,
    new HttpError('Autofill took too long. Try again.', 504),
  );
  const bodyText = await response.text();
  if (!response.ok) {
    console.error('fill-word: Anthropic error', { status: response.status, body: bodyText });
    throw mapAnthropicError(response.status);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    console.error('fill-word: Anthropic response was not JSON');
    throw new HttpError(GENERIC_ERROR, 502);
  }
  const message = anthropicMessageSchema.safeParse(payload);
  if (!message.success) {
    console.error('fill-word: unexpected Anthropic response shape', message.error);
    throw new HttpError(GENERIC_ERROR, 502);
  }
  // A refusal or a cut-off answer may not match the schema, so neither is parsed.
  if (message.data.stop_reason !== 'end_turn') {
    console.error('fill-word: answer did not finish', { stopReason: message.data.stop_reason });
    throw new HttpError(GENERIC_ERROR, 502);
  }
  for (const block of message.data.content) {
    const text = textBlockSchema.safeParse(block);
    if (!text.success) {
      continue;
    }
    let proposal: unknown;
    try {
      proposal = JSON.parse(text.data.text);
    } catch {
      console.error('fill-word: answer was not JSON');
      throw new HttpError(GENERIC_ERROR, 502);
    }
    const parsed = proposalSchema.safeParse(proposal);
    if (!parsed.success) {
      console.error('fill-word: answer failed validation', parsed.error);
      throw new HttpError(GENERIC_ERROR, 502);
    }
    return parsed.data;
  }
  console.error('fill-word: no text block in Anthropic response');
  throw new HttpError(GENERIC_ERROR, 502);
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
    console.error('fill-word: client setup failed', error);
    return errorResponse('The server is not configured correctly.', 500);
  }

  // verify_jwt also lets the public anon key through, and this function spends
  // AI credits without touching any RLS-guarded row, so it checks for a user.
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth?.user) {
    return errorResponse('Sign in to use autofill.', 401);
  }

  const body = await req.json().catch(() => null);
  const parsedBody = requestSchema.safeParse(body);
  if (!parsedBody.success) {
    return errorResponse('Send a noun or verb with at least one form filled in.', 400);
  }
  const { type, meaning } = parsedBody.data;
  const keys = FORM_KEYS[type];
  const given: Record<string, string> = {};
  for (const key of keys) {
    given[key] = (parsedBody.data.fields[key] ?? '').trim();
  }
  if (!hasArabicForm(given, keys)) {
    return errorResponse('Type at least one form in Arabic first.', 400);
  }

  try {
    const proposal = await requestProposal(type, given, meaning.trim());
    if (!proposal.recognized) {
      return errorResponse("Couldn't recognize that word. Check the spelling and try again.", 422);
    }
    const filled: FilledWord = mergeFilledWord(
      { fields: given, meaning },
      { fields: proposal.fields, meaning: proposal.meaning },
      keys,
    );
    console.log('fill-word: filled', { type, given, filled });
    return jsonResponse(filled);
  } catch (error) {
    if (error instanceof HttpError) {
      return errorResponse(error.message, error.status);
    }
    console.error('fill-word: unexpected failure', error);
    return errorResponse(GENERIC_ERROR, 500);
  }
});
