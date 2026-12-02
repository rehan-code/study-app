import { describe, expect, it } from 'vitest';

import { hasArabicForm, mergeFilledWord } from './word-fill.ts';

const VERB_KEYS = [
  'past',
  'preposition',
  'present',
  'imperative',
  'masdar',
  'activeParticiple',
  'passiveParticiple',
] as const;

const NOUN_KEYS = ['arabic', 'plural1', 'plural2'] as const;

const PROPOSED_VERB = {
  fields: {
    past: 'حَصَلَ',
    preposition: 'عَلَى',
    present: 'يَحْصُلُ',
    imperative: 'اُحْصُلْ',
    masdar: 'حُصُولٌ',
    activeParticiple: 'حَاصِلٌ',
    passiveParticiple: 'مَحْصُولٌ',
  },
  meaning: 'to obtain',
};

describe('hasArabicForm', () => {
  it('is true when any form holds Arabic letters', () => {
    expect(hasArabicForm({ past: '', present: 'يحصل' }, VERB_KEYS)).toBe(true);
  });

  it('is false for blank forms, dashes and Latin text', () => {
    expect(hasArabicForm({ past: '  ', present: '-', masdar: 'husool' }, VERB_KEYS)).toBe(false);
  });

  it('ignores fields outside the given keys', () => {
    expect(hasArabicForm({ note: 'حصل' }, VERB_KEYS)).toBe(false);
  });
});

describe('mergeFilledWord', () => {
  it('fills every blank form from the proposal', () => {
    const merged = mergeFilledWord(
      { fields: { present: 'يَحْصُلُ' }, meaning: '' },
      PROPOSED_VERB,
      VERB_KEYS,
    );
    expect(merged).toEqual({ fields: PROPOSED_VERB.fields, meaning: 'to obtain' });
  });

  it('adds harakat to a form typed bare, keeping its letters', () => {
    const merged = mergeFilledWord(
      { fields: { past: 'حصل' }, meaning: '' },
      PROPOSED_VERB,
      VERB_KEYS,
    );
    expect(merged.fields.past).toBe('حَصَلَ');
  });

  it('keeps a typed form whose letters the proposal changed', () => {
    const merged = mergeFilledWord(
      { fields: { past: 'حاصل' }, meaning: '' },
      PROPOSED_VERB,
      VERB_KEYS,
    );
    expect(merged.fields.past).toBe('حاصل');
  });

  it('never strips harakat the learner already typed', () => {
    const merged = mergeFilledWord(
      { fields: { past: 'حَصَلَ' }, meaning: '' },
      { fields: { past: 'حصل' }, meaning: '' },
      VERB_KEYS,
    );
    expect(merged.fields.past).toBe('حَصَلَ');
  });

  it('leaves a form blank when the proposal has none, a dash, or no Arabic', () => {
    const merged = mergeFilledWord(
      { fields: { arabic: 'كِتَابٌ' }, meaning: 'Book' },
      { fields: { arabic: 'كِتَابٌ', plural1: 'kutub', plural2: '-' }, meaning: 'book' },
      NOUN_KEYS,
    );
    expect(merged.fields).toEqual({ arabic: 'كِتَابٌ', plural1: null, plural2: null });
  });

  it("keeps the learner's meaning over the proposed one", () => {
    const merged = mergeFilledWord(
      { fields: { past: 'حصل' }, meaning: '  To get ' },
      PROPOSED_VERB,
      VERB_KEYS,
    );
    expect(merged.meaning).toBe('To get');
  });

  it('returns an empty meaning when neither side has one', () => {
    const merged = mergeFilledWord(
      { fields: { past: 'حصل' }, meaning: '' },
      { fields: {}, meaning: ' ' },
      VERB_KEYS,
    );
    expect(merged.meaning).toBe('');
  });

  it('only returns the given keys, trimmed', () => {
    const merged = mergeFilledWord(
      { fields: { arabic: ' بَيْتٌ ', note: 'ignored' }, meaning: '' },
      { fields: { plural1: ' بُيُوتٌ ', extra: 'x' }, meaning: 'house' },
      NOUN_KEYS,
    );
    expect(merged.fields).toEqual({ arabic: 'بَيْتٌ', plural1: 'بُيُوتٌ', plural2: null });
  });
});
