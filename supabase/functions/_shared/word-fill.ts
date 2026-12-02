import { chooseVocalized } from './vocalize.ts';

/** Any letter of the Arabic script, presentation forms aside. */
const ARABIC_LETTER = /[ء-يٱ-ۓ]/u;

/** One word as the learner typed it, or as the model proposed it; blank forms are "". */
export interface WordForms {
  fields: Readonly<Record<string, string | undefined>>;
  meaning: string;
}

export interface FilledWord {
  fields: Record<string, string | null>;
  meaning: string;
}

/** Blank cells and lone dashes mean "no such form", as on the workbook pages. */
function filledText(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim();
  if (trimmed === '' || trimmed === '-') {
    return null;
  }
  return trimmed;
}

/** Autofill needs at least one form in Arabic script to know which word is meant. */
export function hasArabicForm(fields: WordForms['fields'], keys: readonly string[]): boolean {
  return keys.some((key) => ARABIC_LETTER.test(filledText(fields[key]) ?? ''));
}

/**
 * Joins what the learner typed with what the model proposed. A form the
 * learner typed keeps its letters: `chooseVocalized` lets the proposal add or
 * correct harakat only when it is the same word, so autofill can never swap in
 * a different word than the one they know. A blank form takes the proposal,
 * provided it is written in Arabic at all.
 */
export function mergeFilledWord(
  given: WordForms,
  proposed: WordForms,
  keys: readonly string[],
): FilledWord {
  const fields: Record<string, string | null> = {};
  for (const key of keys) {
    const typed = filledText(given.fields[key]);
    const suggestion = filledText(proposed.fields[key]);
    if (typed !== null) {
      fields[key] = chooseVocalized(typed, suggestion);
    } else if (suggestion !== null && ARABIC_LETTER.test(suggestion)) {
      fields[key] = suggestion;
    } else {
      fields[key] = null;
    }
  }
  return {
    fields,
    meaning: filledText(given.meaning) ?? filledText(proposed.meaning) ?? '',
  };
}
