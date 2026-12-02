import { File, UploadType } from 'expo-file-system';
import { z } from 'zod';

import {
  cardFromRow,
  type Card,
  type CardFields,
  type CardType,
  type ScanKind,
} from '@/domain/cards';
import {
  compareLessons,
  lessonFromRow,
  lessonNameKey,
  missingLessonNames,
  type Lesson,
} from '@/domain/lessons';
import { pdfImportFromRow, type ImportPageRange, type PdfImport } from '@/domain/pdf-import';
import {
  draftToCardSeed,
  validateDrafts,
  type DraftValidation,
  type ReviewDraft,
} from '@/domain/scan-review';
import { scanFromRow, type Scan } from '@/domain/scans';
import { newSrsState, type SrsState } from '@/domain/srs';
import { startingSrs, studiedProgressByWord } from '@/domain/word-key';
import { getSupabase, makeStorageSlug } from '@/lib/supabase';

export const queryKeys = {
  lessons: ['lessons'] as const,
  cards: (lessonIds: readonly string[]) => ['cards', [...lessonIds].sort()] as const,
  card: (id: string) => ['cards', 'byId', id] as const,
  scans: ['scans'] as const,
  scan: (id: string) => ['scans', 'byId', id] as const,
  signedUrl: (bucket: string, path: string) => ['signed-url', bucket, path] as const,
  pdfImports: ['pdf-imports'] as const,
};

/** Virtual filter id for cards without a lesson. */
export const NO_LESSON_ID = 'no-lesson';

const DUPLICATE_KEY_CODE = '23505';

function raise(action: string, error: { message?: string } | null): never {
  if (error?.message) {
    console.warn(`[queries] ${action} failed:`, error.message);
  }
  throw new Error(`Couldn't ${action}. Please try again.`);
}

async function requireUserId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getSession();
  if (error !== null || data.session === null) {
    throw new Error('You need to be signed in for that.');
  }
  return data.session.user.id;
}

export async function listLessons(): Promise<Lesson[]> {
  const { data, error } = await getSupabase().from('lessons').select('*');
  if (error !== null) {
    raise('load your lessons', error);
  }
  return (data ?? []).map(lessonFromRow).sort(compareLessons);
}

export async function createLesson(name: string): Promise<Lesson> {
  const { data, error } = await getSupabase()
    .from('lessons')
    .insert({ name: name.trim() })
    .select('*')
    .single();
  if (error !== null) {
    if (error.code === DUPLICATE_KEY_CODE) {
      throw new Error('A lesson with that name already exists.');
    }
    raise('create the lesson', error);
  }
  return lessonFromRow(data);
}

export async function renameLesson(id: string, name: string): Promise<void> {
  const { error } = await getSupabase().from('lessons').update({ name: name.trim() }).eq('id', id);
  if (error !== null) {
    if (error.code === DUPLICATE_KEY_CODE) {
      throw new Error('A lesson with that name already exists.');
    }
    raise('rename the lesson', error);
  }
}

export async function deleteLesson(id: string): Promise<void> {
  const { error } = await getSupabase().from('lessons').delete().eq('id', id);
  if (error !== null) {
    raise('delete the lesson', error);
  }
}

export async function listCards(lessonIds: readonly string[]): Promise<Card[]> {
  let query = getSupabase().from('cards').select('*');
  const includeNoLesson = lessonIds.includes(NO_LESSON_ID);
  const realIds = lessonIds.filter((id) => id !== NO_LESSON_ID);
  if (lessonIds.length > 0) {
    if (includeNoLesson && realIds.length > 0) {
      const quoted = realIds.map((id) => `"${id}"`).join(',');
      query = query.or(`lesson_id.in.(${quoted}),lesson_id.is.null`);
    } else if (includeNoLesson) {
      query = query.is('lesson_id', null);
    } else {
      query = query.in('lesson_id', realIds);
    }
  }
  const { data, error } = await query.order('created_at', { ascending: true });
  if (error !== null) {
    raise('load your cards', error);
  }
  return (data ?? []).map(cardFromRow);
}

export async function getCard(id: string): Promise<Card> {
  const { data, error } = await getSupabase().from('cards').select('*').eq('id', id).single();
  if (error !== null) {
    raise('load that card', error);
  }
  return cardFromRow(data);
}

export async function updateCardContent(
  id: string,
  fields: CardFields,
  meaning: string,
): Promise<void> {
  const { error } = await getSupabase().from('cards').update({ fields, meaning }).eq('id', id);
  if (error !== null) {
    raise('save the card', error);
  }
}

export async function setCardImageEnabled(id: string, enabled: boolean): Promise<void> {
  const { error } = await getSupabase()
    .from('cards')
    .update({ image_enabled: enabled })
    .eq('id', id);
  if (error !== null) {
    raise('update the card', error);
  }
}

export async function setCardLesson(id: string, lessonId: string | null): Promise<void> {
  const { error } = await getSupabase().from('cards').update({ lesson_id: lessonId }).eq('id', id);
  if (error !== null) {
    raise('move the card', error);
  }
}

/** SRS state as the cards table stores it. */
function srsColumns(srs: SrsState): {
  box: number;
  due_at: string;
  correct_count: number;
  incorrect_count: number;
  last_reviewed_at: string | null;
} {
  return {
    box: srs.box,
    due_at: srs.dueAt.toISOString(),
    correct_count: srs.correctCount,
    incorrect_count: srs.incorrectCount,
    last_reviewed_at: srs.lastReviewedAt === null ? null : srs.lastReviewedAt.toISOString(),
  };
}

export async function resetCardProgress(id: string): Promise<void> {
  const { error } = await getSupabase()
    .from('cards')
    .update(srsColumns(newSrsState(new Date())))
    .eq('id', id);
  if (error !== null) {
    raise('reset the card', error);
  }
}

export async function deleteCard(id: string): Promise<void> {
  const { error } = await getSupabase().from('cards').delete().eq('id', id);
  if (error !== null) {
    raise('delete the card', error);
  }
}

export async function applyReview(cardId: string, srs: SrsState): Promise<void> {
  const { error } = await getSupabase().from('cards').update(srsColumns(srs)).eq('id', cardId);
  if (error !== null) {
    raise('save your answer', error);
  }
}

export async function listScans(): Promise<Scan[]> {
  const { data, error } = await getSupabase()
    .from('scans')
    .select('*')
    .order('created_at', { ascending: false });
  if (error !== null) {
    raise('load your scans', error);
  }
  return (data ?? []).map(scanFromRow);
}

export async function getScan(id: string): Promise<Scan> {
  const { data, error } = await getSupabase().from('scans').select('*').eq('id', id).single();
  if (error !== null) {
    raise('load that scan', error);
  }
  return scanFromRow(data);
}

export async function createScan(kind: ScanKind, pagePaths: string[]): Promise<Scan> {
  const { data, error } = await getSupabase()
    .from('scans')
    .insert({ kind, page_paths: pagePaths })
    .select('*')
    .single();
  if (error !== null) {
    raise('save the scan', error);
  }
  return scanFromRow(data);
}

export async function deleteScan(id: string): Promise<void> {
  const { error } = await getSupabase().from('scans').delete().eq('id', id);
  if (error !== null) {
    raise('delete the scan', error);
  }
}

export async function uploadScanPage(localUri: string): Promise<string> {
  const userId = await requireUserId();
  const response = await fetch(localUri);
  if (!response.ok) {
    throw new Error("Couldn't read that photo. Please try again.");
  }
  const body = await response.arrayBuffer();
  const path = `${userId}/${makeStorageSlug()}.jpg`;
  const { error } = await getSupabase()
    .storage.from('scans')
    .upload(path, body, { contentType: 'image/jpeg' });
  if (error !== null) {
    raise('upload the photo', error);
  }
  return path;
}

export async function getSignedUrl(bucket: 'scans' | 'card-images', path: string): Promise<string> {
  const { data, error } = await getSupabase().storage.from(bucket).createSignedUrl(path, 3600);
  if (error !== null || data === null) {
    raise('load the image', error);
  }
  return data.signedUrl;
}

export interface SaveReviewInput {
  scan: Scan;
  drafts: ReviewDraft[];
}

function describeDraftProblem(problem: DraftValidation): string {
  if (problem.problem === 'missing_headline') {
    return 'One of the rows is missing its Arabic text. Fill it in or remove the row.';
  }
  return 'One of the rows is missing its meaning. Fill it in or remove the row.';
}

/** Insert that falls back to lookup, so a lesson another save already created is reused. */
async function getOrCreateLessonId(name: string): Promise<string> {
  const { data, error } = await getSupabase().from('lessons').insert({ name }).select('*').single();
  if (error === null) {
    return lessonFromRow(data).id;
  }
  if (error.code !== DUPLICATE_KEY_CODE) {
    raise('create the lesson', error);
  }
  const { data: existing, error: lookupError } = await getSupabase()
    .from('lessons')
    .select('*')
    .eq('name', name)
    .single();
  if (lookupError !== null) {
    raise('create the lesson', lookupError);
  }
  return lessonFromRow(existing).id;
}

/** Lesson ids keyed by `lessonNameKey`, creating any named lesson that does not exist yet. */
async function resolveLessonIds(names: readonly (string | null)[]): Promise<Map<string, string>> {
  const lessons = await listLessons();
  const idsByKey = new Map<string, string>();
  for (const lesson of lessons) {
    idsByKey.set(lessonNameKey(lesson.name), lesson.id);
  }
  const missing = missingLessonNames(
    names,
    lessons.map((lesson) => lesson.name),
  );
  for (const name of missing) {
    idsByKey.set(lessonNameKey(name), await getOrCreateLessonId(name));
  }
  return idsByKey;
}

const insertedCardIdsSchema = z.array(z.object({ id: z.string() }));

export async function saveReviewedCards(
  input: SaveReviewInput,
): Promise<{ created: number; cardIds: string[] }> {
  const included = input.drafts.filter((draft) => !draft.excluded);
  const problems = validateDrafts(included);
  if (problems.length > 0) {
    throw new Error(describeDraftProblem(problems[0]));
  }
  const lessonIdsByKey = await resolveLessonIds(included.map((draft) => draft.lessonName));
  // A word already in the collection keeps the progress it has earned, so the
  // same word met again in another lesson is not studied from scratch.
  const studied = studiedProgressByWord(await listCards([]));
  const now = new Date();
  const rows = included.map((draft) => {
    const seed = draftToCardSeed(draft);
    const lessonName = draft.lessonName?.trim();
    return {
      type: seed.type,
      fields: seed.fields,
      meaning: seed.meaning,
      lesson_id: lessonName ? (lessonIdsByKey.get(lessonNameKey(lessonName)) ?? null) : null,
      scan_id: input.scan.id,
      ...srsColumns(startingSrs(studied, seed, now)),
    };
  });
  // A save that failed midway can be retried: replacing this scan's cards
  // keeps the retry from duplicating them, mirroring how import-pdf-batch
  // replaces its own page batch.
  const { error: cleanupError } = await getSupabase()
    .from('cards')
    .delete()
    .eq('scan_id', input.scan.id);
  if (cleanupError !== null) {
    raise('save your cards', cleanupError);
  }
  let cardIds: string[] = [];
  if (rows.length > 0) {
    const { data, error } = await getSupabase().from('cards').insert(rows).select('id');
    if (error !== null) {
      raise('save your cards', error);
    }
    const parsedIds = insertedCardIdsSchema.safeParse(data);
    if (!parsedIds.success) {
      raise('save your cards', { message: 'insert returned unexpected rows' });
    }
    cardIds = parsedIds.data.map((row) => row.id);
  }
  const { error: statusError } = await getSupabase()
    .from('scans')
    .update({ status: 'reviewed' })
    .eq('id', input.scan.id);
  if (statusError !== null) {
    raise('finish the review', statusError);
  }
  return { created: rows.length, cardIds };
}

export interface NewCardInput {
  type: CardType;
  fields: CardFields;
  meaning: string;
  /** Created when no lesson has this name yet; null leaves the card without a lesson. */
  lessonName: string | null;
}

const insertedCardIdSchema = z.object({ id: z.string() });

/** Saves one card typed in by hand and returns its id. */
export async function createCard(input: NewCardInput): Promise<string> {
  const lessonName = input.lessonName?.trim() ?? '';
  let lessonId: string | null = null;
  if (lessonName !== '') {
    const idsByKey = await resolveLessonIds([lessonName]);
    lessonId = idsByKey.get(lessonNameKey(lessonName)) ?? null;
  }
  // Same rule as the scan and book imports: a word already studied under
  // another lesson keeps its progress rather than arriving new.
  const studied = studiedProgressByWord(await listCards([]));
  const { data, error } = await getSupabase()
    .from('cards')
    .insert({
      type: input.type,
      fields: input.fields,
      meaning: input.meaning,
      lesson_id: lessonId,
      ...srsColumns(startingSrs(studied, input, new Date())),
    })
    .select('id')
    .single();
  if (error !== null) {
    raise('save the word', error);
  }
  const parsed = insertedCardIdSchema.safeParse(data);
  if (!parsed.success) {
    raise('save the word', { message: 'insert returned an unexpected row' });
  }
  return parsed.data.id;
}

/** A whole book is far too big to size up in a progress-free wait. */
export type UploadProgress = (fraction: number) => void;

function describeUploadFailure(status: number, body: string, sizeBytes: number): string {
  if (status === 413 || body.includes('exceeded the maximum allowed size')) {
    // Only whole-book uploads can get here now, and the free Supabase plan caps
    // the limit at 50 MB, so pointing at the setting would be a dead end.
    return `These pages come to ${formatMegabytes(sizeBytes)}, over the upload limit on your Supabase project. Import fewer pages at a time.`;
  }
  if (status === 401 || status === 403) {
    return 'Your session expired while uploading. Sign in again and retry.';
  }
  console.warn(`[queries] pdf upload failed with ${status}:`, body);
  return "Couldn't upload the PDF. Please try again.";
}

function formatMegabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

/**
 * Uploads a picked PDF into the scans bucket under the user's import folder.
 *
 * The file streams off disk through a signed upload URL. Reading it in JS
 * first (fetch + arrayBuffer, then a supabase-js body) base64 encodes a book
 * sized PDF twice to cross the bridge, which no phone survives.
 */
export async function uploadPdf(localUri: string, onProgress?: UploadProgress): Promise<string> {
  const userId = await requireUserId();
  const file = new File(localUri);
  if (!file.exists) {
    throw new Error("Couldn't find that PDF any more. Pick the file again.");
  }
  const path = `${userId}/imports/${makeStorageSlug()}.pdf`;
  const { data, error } = await getSupabase().storage.from('scans').createSignedUploadUrl(path);
  if (error !== null || data === null) {
    raise('upload the PDF', error);
  }
  // Native progress fires per chunk; a book would re-render the bar hundreds of
  // times for the same visible percentage.
  let reportedPercent = -1;
  const result = await file.upload(data.signedUrl, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    headers: { 'content-type': 'application/pdf', 'cache-control': 'max-age=3600' },
    onProgress: ({ bytesSent, totalBytes }) => {
      if (onProgress === undefined || totalBytes <= 0) {
        return;
      }
      const fraction = Math.min(1, bytesSent / totalBytes);
      const percent = Math.round(fraction * 100);
      if (percent !== reportedPercent) {
        reportedPercent = percent;
        onProgress(fraction);
      }
    },
  });
  if (result.status >= 400) {
    throw new Error(describeUploadFailure(result.status, result.body, file.size));
  }
  return path;
}

export async function createPdfImport(
  storagePath: string,
  range: ImportPageRange,
  totalPages: number | null,
  pageOffset: number,
): Promise<PdfImport> {
  const { data, error } = await getSupabase()
    .from('pdf_imports')
    .insert({
      storage_path: storagePath,
      from_page: range.fromPage,
      to_page: range.toPage,
      // The resume cursor starts at the selection, not at the book's first page.
      next_page: range.fromPage,
      // Counted on the device when the preview opened the book, so progress is
      // honest from the first batch instead of after it.
      total_pages: totalPages,
      // Where this upload sits in the printed book, so the range still reads in
      // the book's own page numbers even though only a slice was sent.
      page_offset: pageOffset,
    })
    .select('*')
    .single();
  if (error !== null) {
    raise('start the import', error);
  }
  return pdfImportFromRow(data);
}

/**
 * Every card still waiting for a picture, whatever produced it. Cards whose
 * picture was turned off are left alone; that is a deliberate choice, not a gap.
 */
export async function listCardIdsWithoutImages(): Promise<string[]> {
  const { data, error } = await getSupabase()
    .from('cards')
    .select('id')
    .eq('image_enabled', true)
    .is('ai_image_path', null);
  if (error !== null) {
    raise('find the cards without pictures', error);
  }
  const parsed = insertedCardIdsSchema.safeParse(data);
  if (!parsed.success) {
    raise('find the cards without pictures', { message: 'select returned unexpected rows' });
  }
  return parsed.data.map((row) => row.id);
}

/**
 * Cards an import created that still have no picture. Imported cards are
 * inserted by the edge function, which never touches fal.ai, so generating
 * their images is the app's job once the pages are read.
 */
export async function listImportedCardIdsWithoutImages(importId: string): Promise<string[]> {
  const { data, error } = await getSupabase()
    .from('cards')
    .select('id')
    .eq('pdf_import_id', importId)
    .eq('image_enabled', true)
    .is('ai_image_path', null);
  if (error !== null) {
    raise('find the imported cards', error);
  }
  const parsed = insertedCardIdsSchema.safeParse(data);
  if (!parsed.success) {
    raise('find the imported cards', { message: 'select returned unexpected rows' });
  }
  return parsed.data.map((row) => row.id);
}

/** The most recent import, done or not; null when none was ever started. */
export async function getLatestPdfImport(): Promise<PdfImport | null> {
  const { data, error } = await getSupabase()
    .from('pdf_imports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error !== null) {
    raise('load your imports', error);
  }
  return data === null ? null : pdfImportFromRow(data);
}
