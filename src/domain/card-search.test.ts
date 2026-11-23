import { describe, expect, it } from 'vitest';

import { buildCardSearchIndex, searchCards } from '@/domain/card-search';
import type { Card, PhraseFields, VerbFields, VocabFields } from '@/domain/cards';

const CREATED = new Date('2026-07-06T10:00:00.000Z');

const BASE = {
  lessonId: 'lesson-1',
  scanId: null,
  aiImagePath: null,
  imageEnabled: true,
  srs: { box: 0, dueAt: CREATED, correctCount: 0, incorrectCount: 0, lastReviewedAt: null },
  createdAt: CREATED,
};

function vocab(id: string, arabic: string, meaning: string, more: Partial<VocabFields> = {}): Card {
  return {
    ...BASE,
    id,
    type: 'vocab',
    meaning,
    fields: {
      arabic,
      plural1: null,
      plural2: null,
      synonym: null,
      synonymPlural: null,
      antonym: null,
      antonymPlural: null,
      note: null,
      ...more,
    },
  };
}

function verb(id: string, past: string, meaning: string, more: Partial<VerbFields> = {}): Card {
  return {
    ...BASE,
    id,
    type: 'verb',
    meaning,
    fields: {
      past,
      preposition: null,
      present: null,
      imperative: null,
      masdar: null,
      activeParticiple: null,
      passiveParticiple: null,
      note: null,
      ...more,
    },
  };
}

function phrase(
  id: string,
  arabic: string,
  meaning: string,
  more: Partial<PhraseFields> = {},
): Card {
  return { ...BASE, id, type: 'phrase', meaning, fields: { arabic, note: null, ...more } };
}

const BOOK = vocab('book', 'كِتَابٌ', 'Book', { plural1: 'كُتُبٌ' });
const HOUSE = vocab('house', 'بَيْتٌ', 'House', { plural1: 'بُيُوتٌ' });
const FAMILY = vocab('family', 'أُسْرَةٌ', 'Family', { plural1: 'أُسَرٌ' });
const HOSPITAL = vocab('hospital', 'مُسْتَشْفًى', 'Hospital');
const BIG = vocab('big', 'كَبِيرٌ', 'Big, large', { antonym: 'صَغِيرٌ' });
const WRITE = verb('write', 'كَتَبَ', 'To write', { present: 'يَكْتُبُ', masdar: 'كِتَابَةٌ' });
const CALL = verb('call', 'اِتَّصَلَ', 'To call, to contact', {
  preposition: 'بـ',
  present: 'يَتَّصِلُ',
  masdar: 'اِتِّصَالٌ',
});
const GREETING = phrase('greeting', 'صَبَاحُ الْخَيْرِ', 'Good morning (a greeting)');

const ALL = [BOOK, HOUSE, FAMILY, HOSPITAL, BIG, WRITE, CALL, GREETING];

function ids(cards: readonly Card[], query: string): string[] {
  return searchCards(buildCardSearchIndex(cards), query).map((hit) => hit.card.id);
}

describe('searchCards in Arabic', () => {
  it('finds a word typed without its harakat', () => {
    expect(ids(ALL, 'بيت')).toEqual(['house']);
  });

  it('finds a word typed with different harakat than the card has', () => {
    expect(ids(ALL, 'بَيت')).toEqual(['house']);
  });

  it('finds a word from part of it', () => {
    expect(ids(ALL, 'مستش')).toEqual(['hospital']);
  });

  it('treats the hamza seats as one letter', () => {
    expect(ids(ALL, 'اسرة')).toEqual(['family']);
    expect(ids([vocab('question', 'سُؤَالٌ', 'Question')], 'سوال')).toEqual(['question']);
  });

  it('treats ta marbuta as ha and alif maqsura as ya', () => {
    expect(ids(ALL, 'اسره')).toEqual(['family']);
    expect(ids(ALL, 'مستشفي')).toEqual(['hospital']);
  });

  it('reads the lookalike letters the book fonts substitute', () => {
    expect(ids(ALL, 'کبیر')).toEqual(['big']);
  });

  it('ignores tatweel in the query and on the card', () => {
    expect(ids(ALL, 'بـيـت')).toEqual(['house']);
    expect(ids(ALL, 'اتصل ب')).toEqual(['call']);
  });

  it('finds a phrase from any of its words', () => {
    expect(ids(ALL, 'الخير')).toEqual(['greeting']);
    expect(ids(ALL, 'صباح الخير')).toEqual(['greeting']);
  });
});

describe('searchCards in English', () => {
  it('finds a meaning whatever the letter case', () => {
    expect(ids(ALL, 'HOUSE')).toEqual(['house']);
    expect(ids(ALL, 'house')).toEqual(['house']);
  });

  it('finds a meaning from part of a word', () => {
    expect(ids(ALL, 'hosp')).toEqual(['hospital']);
  });

  it('sees past punctuation around a word', () => {
    expect(ids(ALL, 'greeting')).toEqual(['greeting']);
    expect(ids(ALL, 'large')).toEqual(['big']);
    expect(ids(ALL, '"big"')).toEqual(['big']);
  });

  it('needs every word of the query to match', () => {
    expect(ids(ALL, 'to call')).toEqual(['call']);
    expect(ids(ALL, 'good night')).toEqual([]);
  });

  it('matches the words of a query in any order', () => {
    expect(ids(ALL, 'contact call')).toEqual(['call']);
  });
});

describe('searchCards across both languages', () => {
  it('takes Arabic and English in one query', () => {
    expect(ids(ALL, 'كتب write')).toEqual(['write']);
  });

  it('finds nothing for a blank query or one with only punctuation', () => {
    expect(ids(ALL, '')).toEqual([]);
    expect(ids(ALL, '   ')).toEqual([]);
    expect(ids(ALL, '?!')).toEqual([]);
  });

  it('finds nothing in an empty collection', () => {
    expect(ids([], 'book')).toEqual([]);
  });

  it('does not search notes', () => {
    const noted = vocab('noted', 'قَلَمٌ', 'Pen', { note: 'compare with pencil' });
    expect(ids([noted], 'pencil')).toEqual([]);
  });
});

describe('searchCards through other forms', () => {
  it('finds a verb by its present tense and says which form matched', () => {
    const hits = searchCards(buildCardSearchIndex(ALL), 'يتصل');
    expect(hits.map((hit) => hit.card.id)).toEqual(['call']);
    expect(hits[0]?.matchedForm).toMatchObject({ key: 'present', value: 'يَتَّصِلُ' });
  });

  it('finds a noun by its plural', () => {
    const hits = searchCards(buildCardSearchIndex(ALL), 'بيوت');
    expect(hits.map((hit) => hit.card.id)).toEqual(['house']);
    expect(hits[0]?.matchedForm).toMatchObject({ key: 'plural1', label: 'First plural' });
  });

  it('finds a word by its opposite', () => {
    const hits = searchCards(buildCardSearchIndex(ALL), 'صغير');
    expect(hits.map((hit) => hit.card.id)).toEqual(['big']);
    expect(hits[0]?.matchedForm?.key).toBe('antonym');
  });

  it('reports no form when the headline or meaning matched', () => {
    const hits = searchCards(buildCardSearchIndex(ALL), 'اتصل');
    expect(hits[0]?.matchedForm).toBeNull();
  });

  it('names the first matching form when a query word is only in the other forms', () => {
    const hits = searchCards(buildCardSearchIndex(ALL), 'call اتصال');
    expect(hits.map((hit) => hit.card.id)).toEqual(['call']);
    expect(hits[0]?.matchedForm?.key).toBe('masdar');
  });
});

describe('searchCards ordering', () => {
  it('puts the headword before cards that only hold the letters in another form', () => {
    // كتب is the verb itself, the plural of "book", and inside the masdar of neither.
    expect(ids([BOOK, WRITE], 'كتب')).toEqual(['write', 'book']);
  });

  it('ranks whole entry, whole word, word start, inside a word, then other forms', () => {
    const cards = [
      vocab('other-form', 'مَدْخَلٌ', 'Entrance', { synonym: 'بَابٌ' }),
      vocab('inside', 'الْبَابُ', 'The door'),
      vocab('start', 'بَابِلُ', 'Babylon'),
      phrase('word', 'بَابٌ كَبِيرٌ', 'A big door'),
      vocab('entry', 'بَابٌ', 'Door'),
    ];
    expect(ids(cards, 'باب')).toEqual(['entry', 'word', 'start', 'inside', 'other-form']);
  });

  it('ranks English the same way', () => {
    const cards = [
      vocab('inside', 'قَدِيمٌ', 'Ago'),
      vocab('start', 'هَدَفٌ', 'Goal'),
      verb('word', 'ذَهَبَ', 'To go'),
      vocab('entry', 'اِذْهَبْ', 'Go'),
    ];
    expect(ids(cards, 'go')).toEqual(['entry', 'word', 'start', 'inside']);
  });

  it('lets the weakest word of the query set the rank', () => {
    const cards = [
      verb('partial', 'خَرَجَ', 'To go outside'),
      verb('whole', 'خَرَجَ', 'To go out now'),
    ];
    expect(ids(cards, 'go out')).toEqual(['whole', 'partial']);
  });

  it('keeps the order of the collection between equal matches', () => {
    const cards = [vocab('first', 'بَابٌ', 'Door'), vocab('second', 'بَابٌ', 'Gate')];
    expect(ids(cards, 'باب')).toEqual(['first', 'second']);
  });
});
