import { describe, expect, it } from 'vitest';

import type { CardDraft } from '@/features/library/card-draft';
import {
  applyAutofill,
  autofillRequestFields,
  canAutofill,
  countAutofillChanges,
  describeAutofillResult,
  emptyWordDraft,
  formKeys,
  hasDraftContent,
} from '@/features/library/word-autofill';
import type { FilledWord } from '@/lib/api';

function verbDraft(fields: Record<string, string>, meaning = ''): CardDraft {
  const draft = emptyWordDraft('verb');
  return { fields: { ...draft.fields, ...fields }, meaning };
}

const FILLED_VERB: FilledWord = {
  fields: {
    past: 'اِتَّصَلَ',
    preposition: 'بِـ',
    present: 'يَتَّصِلُ',
    imperative: 'اِتَّصِلْ',
    masdar: 'اِتِّصَالٌ',
    activeParticiple: 'مُتَّصِلٌ',
    passiveParticiple: null,
  },
  meaning: 'to call',
};

describe('formKeys', () => {
  it('lists every field but the note, in display order', () => {
    expect(formKeys('vocab')).toEqual([
      'arabic',
      'plural1',
      'plural2',
      'synonym',
      'synonymPlural',
      'antonym',
      'antonymPlural',
    ]);
    expect(formKeys('verb')).not.toContain('note');
  });
});

describe('emptyWordDraft', () => {
  it('holds an empty string for every field, note included', () => {
    const draft = emptyWordDraft('vocab');
    expect(draft.meaning).toBe('');
    expect(Object.values(draft.fields).every((value) => value === '')).toBe(true);
    expect(draft.fields).toHaveProperty('note', '');
  });
});

describe('hasDraftContent', () => {
  it('is false until a field or the meaning holds more than spaces', () => {
    expect(hasDraftContent(emptyWordDraft('verb'))).toBe(false);
    expect(hasDraftContent(verbDraft({ past: '  ' }, ' '))).toBe(false);
    expect(hasDraftContent(verbDraft({}, 'to call'))).toBe(true);
    expect(hasDraftContent(verbDraft({ note: 'x' }))).toBe(true);
  });
});

describe('canAutofill', () => {
  it('needs one form written in Arabic', () => {
    expect(canAutofill('verb', verbDraft({ present: 'يتصل' }))).toBe(true);
  });

  it('is false for an empty draft, Latin forms, or a note alone', () => {
    expect(canAutofill('verb', emptyWordDraft('verb'))).toBe(false);
    expect(canAutofill('verb', verbDraft({ past: 'ittasala' }, 'to call'))).toBe(false);
    expect(canAutofill('verb', verbDraft({ note: 'اتصل' }))).toBe(false);
  });
});

describe('autofillRequestFields', () => {
  it('sends every form and leaves the note out', () => {
    const fields = autofillRequestFields('verb', verbDraft({ past: 'اتصل', note: 'mine' }));
    expect(Object.keys(fields)).toEqual(formKeys('verb'));
    expect(fields.past).toBe('اتصل');
  });
});

describe('applyAutofill', () => {
  it('fills the forms and meaning when nothing changed in flight', () => {
    const sent = verbDraft({ past: 'اتصل' });
    const next = applyAutofill('verb', sent, sent, FILLED_VERB);
    expect(next.fields.present).toBe('يَتَّصِلُ');
    expect(next.fields.past).toBe('اِتَّصَلَ');
    expect(next.meaning).toBe('to call');
  });

  it('keeps fields the learner edited while the request ran', () => {
    const sent = verbDraft({ past: 'اتصل' });
    const current = verbDraft({ past: 'اتصل', masdar: 'اتصالات' }, 'to phone');
    const next = applyAutofill('verb', sent, current, FILLED_VERB);
    expect(next.fields.masdar).toBe('اتصالات');
    expect(next.meaning).toBe('to phone');
    expect(next.fields.present).toBe('يَتَّصِلُ');
  });

  it('never clears a field for a form the word lacks', () => {
    const sent = verbDraft({ past: 'اتصل', passiveParticiple: 'متصل به' });
    const next = applyAutofill('verb', sent, sent, FILLED_VERB);
    expect(next.fields.passiveParticiple).toBe('متصل به');
  });

  it('leaves the note untouched', () => {
    const sent = verbDraft({ past: 'اتصل', note: 'from class' });
    const next = applyAutofill('verb', sent, sent, FILLED_VERB);
    expect(next.fields.note).toBe('from class');
  });

  it('keeps the meaning when the result has none', () => {
    const sent = verbDraft({ past: 'اتصل' }, '');
    const next = applyAutofill('verb', sent, sent, { ...FILLED_VERB, meaning: '' });
    expect(next.meaning).toBe('');
  });
});

describe('countAutofillChanges', () => {
  it('counts every form and meaning the result adds or rewrites', () => {
    expect(countAutofillChanges('verb', verbDraft({ past: 'اتصل' }), FILLED_VERB)).toBe(7);
  });

  it('is zero when the result only trims what was sent', () => {
    const sent = verbDraft({ past: ' اِتَّصَلَ ' }, 'to call ');
    const filled: FilledWord = {
      fields: { past: 'اِتَّصَلَ', present: null },
      meaning: 'to call',
    };
    expect(countAutofillChanges('verb', sent, filled)).toBe(0);
  });
});

describe('describeAutofillResult', () => {
  it('says when there was nothing to add', () => {
    expect(describeAutofillResult(0)).toBe('Nothing more to fill in.');
    expect(describeAutofillResult(3)).toBe('Filled in. Check the forms before you save.');
  });
});
