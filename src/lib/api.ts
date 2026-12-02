import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { z } from 'zod';

import type { CardType } from '@/domain/cards';
import { parsedScanSchema, type ParsedScan } from '@/domain/parsed-scan';
import { importBatchResultSchema, type ImportBatchResult } from '@/domain/pdf-import';
import { getSupabase } from '@/lib/supabase';

const NETWORK_ERROR_MESSAGE = "Couldn't reach the server. Check your connection and try again.";

const errorPayloadSchema = z.object({ error: z.string().min(1) });

const parseScanResponseSchema = z.object({ parsed: parsedScanSchema });
const generateCardImageResponseSchema = z.object({ path: z.string().min(1) });
const fillWordResponseSchema = z.object({
  fields: z.record(z.string(), z.string().nullable()),
  meaning: z.string(),
});

/** The card types autofill can complete: phrases have no other forms to fill. */
export type FillableCardType = Extract<CardType, 'vocab' | 'verb'>;

/** A word with every form autofill could find; null means the form does not exist. */
export type FilledWord = z.infer<typeof fillWordResponseSchema>;

/** Edge functions respond `{ error }` with a user-safe message on non-2xx statuses. */
async function readFunctionErrorMessage(error: unknown): Promise<string | null> {
  if (!(error instanceof FunctionsHttpError)) {
    return null;
  }
  const context: unknown = error.context;
  const response = context as { json?: () => Promise<unknown> } | null;
  if (!response || typeof response.json !== 'function') {
    return null;
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    // Non-JSON error body; the caller falls back to its generic message.
    return null;
  }
  const parsed = errorPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    return null;
  }
  return parsed.data.error;
}

async function invokeEdgeFunction(
  name: string,
  body: Record<string, unknown>,
  fallbackMessage: string,
): Promise<unknown> {
  const { data, error } = await getSupabase().functions.invoke<unknown>(name, { body });
  if (error !== null && error !== undefined) {
    if (error instanceof FunctionsFetchError) {
      throw new Error(NETWORK_ERROR_MESSAGE);
    }
    const message = await readFunctionErrorMessage(error);
    throw new Error(message ?? fallbackMessage);
  }
  const errorPayload = errorPayloadSchema.safeParse(data);
  if (errorPayload.success) {
    throw new Error(errorPayload.data.error);
  }
  return data;
}

export async function parseScan(scanId: string): Promise<ParsedScan> {
  const fallback = "Couldn't read that page. Please try again.";
  const data = await invokeEdgeFunction('parse-scan', { scanId }, fallback);
  const parsed = parseScanResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(fallback);
  }
  return parsed.data.parsed;
}

/** `idea` is the learner's own words for the picture; null leaves the scene to the server. */
export async function generateCardImage(
  cardId: string,
  idea: string | null = null,
): Promise<{ path: string }> {
  const fallback = "Couldn't create an image for this card. Please try again.";
  const body: Record<string, string> = idea === null ? { cardId } : { cardId, idea };
  const data = await invokeEdgeFunction('generate-card-image', body, fallback);
  const parsed = generateCardImageResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(fallback);
  }
  return { path: parsed.data.path };
}

/**
 * Completes a word from the forms the learner knows. Forms they typed come back
 * with the same letters, at most better vowelled; blank ones come back filled
 * in, or null when the word has no such form.
 */
export async function fillWord(
  type: FillableCardType,
  fields: Record<string, string>,
  meaning: string,
): Promise<FilledWord> {
  const fallback = "Couldn't fill in that word. Try again.";
  const data = await invokeEdgeFunction('fill-word', { type, fields, meaning }, fallback);
  const parsed = fillWordResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(fallback);
  }
  return parsed.data;
}

/** Processes the import's next page batch; call repeatedly until status is done. */
export async function importPdfBatch(importId: string): Promise<ImportBatchResult> {
  const fallback = "Couldn't read those pages. Try resuming the import.";
  const data = await invokeEdgeFunction('import-pdf-batch', { importId }, fallback);
  const parsed = importBatchResultSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(fallback);
  }
  return parsed.data;
}
