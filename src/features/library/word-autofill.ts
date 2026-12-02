import { FIELD_LABELS, type CardType } from '@/domain/cards';
import type { FilledWord } from '@/lib/api';

import type { CardDraft } from '@/features/library/card-draft';

const NOTE_FIELD_KEY = 'note';

/** Any letter of the Arabic script, presentation forms aside. */
const ARABIC_LETTER = /[ء-يٱ-ۓ]/u;

/** Where a word typed in by hand goes unless another lesson is picked. */
export const DEFAULT_ADDED_WORD_LESSON = 'Other';

/** The word's forms, in display order: every field but the free-text note. */
export function formKeys(type: CardType): string[] {
  return FIELD_LABELS[type].map((def) => def.key).filter((key) => key !== NOTE_FIELD_KEY);
}

export function emptyWordDraft(type: CardType): CardDraft {
  const fields: Record<string, string> = {};
  for (const def of FIELD_LABELS[type]) {
    fields[def.key] = '';
  }
  return { fields, meaning: '' };
}

/** Whether anything has been typed yet; until then a missing field is not worth pointing out. */
export function hasDraftContent(draft: CardDraft): boolean {
  return (
    draft.meaning.trim() !== '' || Object.values(draft.fields).some((value) => value.trim() !== '')
  );
}

/** Autofill works out the word from its Arabic, so it needs one form typed in Arabic script. */
export function canAutofill(type: CardType, draft: CardDraft): boolean {
  return formKeys(type).some((key) => ARABIC_LETTER.test(draft.fields[key] ?? ''));
}

/** The forms sent to autofill; the note stays out, it is the learner's own text. */
export function autofillRequestFields(type: CardType, draft: CardDraft): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const key of formKeys(type)) {
    fields[key] = draft.fields[key] ?? '';
  }
  return fields;
}

/**
 * Lays the autofill result over the current draft. `sent` is the draft the
 * request was made from: a field the learner edited while it was in flight
 * keeps their edit, since the result was worked out from the old text. Null
 * forms (no such form) never clear anything.
 */
export function applyAutofill(
  type: CardType,
  sent: CardDraft,
  current: CardDraft,
  filled: FilledWord,
): CardDraft {
  const fields = { ...current.fields };
  for (const key of formKeys(type)) {
    const value = filled.fields[key];
    if (typeof value === 'string' && (current.fields[key] ?? '') === (sent.fields[key] ?? '')) {
      fields[key] = value;
    }
  }
  const meaning =
    filled.meaning !== '' && current.meaning === sent.meaning ? filled.meaning : current.meaning;
  return { fields, meaning };
}

/**
 * How many forms and meanings the result adds or rewrites, measured against
 * what was sent. The server trims what it returns, so trimming alone is no change.
 */
export function countAutofillChanges(type: CardType, sent: CardDraft, filled: FilledWord): number {
  let changed = 0;
  for (const key of formKeys(type)) {
    const value = filled.fields[key];
    if (typeof value === 'string' && value !== (sent.fields[key] ?? '').trim()) {
      changed += 1;
    }
  }
  if (filled.meaning !== '' && filled.meaning !== sent.meaning.trim()) {
    changed += 1;
  }
  return changed;
}

export function describeAutofillResult(changed: number): string {
  if (changed === 0) {
    return 'Nothing more to fill in.';
  }
  return 'Filled in. Check the forms before you save.';
}
