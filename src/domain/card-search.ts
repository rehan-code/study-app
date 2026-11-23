import { cardDetailRows, cardHeadline, type Card, type CardDetailRow } from '@/domain/cards';
import { arabicSkeleton } from '@/domain/word-key';

/**
 * Library search. A card is found through its Arabic or its English, typed
 * the way a learner types: no harakat, whichever hamza the keyboard gave, any
 * letter case. Every word of the query has to appear somewhere on the card.
 */

/**
 * Spellings that are one letter to someone typing a search. Word identity
 * (word-key.ts) keeps these apart on purpose; search must not.
 */
const LOOSE_LETTERS: Record<string, string> = {
  أ: 'ا',
  إ: 'ا',
  آ: 'ا',
  ٱ: 'ا',
  ؤ: 'و',
  ئ: 'ي',
  ى: 'ي',
  ة: 'ه',
};

const WORD_BREAK = /[\s\p{P}]+/u;

/** Rows that are the headword (searched as the headline) or free text, not a form of the word. */
const NOT_A_FORM = new Set(['arabic', 'past', 'note']);

/** The words of a text in the form search compares. */
function searchWords(text: string): string[] {
  const words: string[] = [];
  for (const piece of text.split(WORD_BREAK)) {
    let word = '';
    for (const letter of arabicSkeleton(piece).toLowerCase()) {
      word += LOOSE_LETTERS[letter] ?? letter;
    }
    if (word.length > 0) {
      words.push(word);
    }
  }
  return words;
}

interface IndexedCard {
  card: Card;
  /** Headline and meaning as whole texts, for a query that is the entire entry. */
  headline: string;
  meaning: string;
  /** Words of the headline and the meaning together. */
  mainWords: string[];
  /** The word's other forms: plurals, present tense, synonym and so on. */
  forms: { row: CardDetailRow; words: string[] }[];
}

export type CardSearchIndex = readonly IndexedCard[];

/**
 * Folds every card's text once, so each keystroke only compares strings.
 * Rebuild when the cards change.
 */
export function buildCardSearchIndex(cards: readonly Card[]): CardSearchIndex {
  return cards.map((card) => {
    const headlineWords = searchWords(cardHeadline(card));
    const meaningWords = searchWords(card.meaning);
    return {
      card,
      headline: headlineWords.join(' '),
      meaning: meaningWords.join(' '),
      mainWords: [...headlineWords, ...meaningWords],
      forms: cardDetailRows(card)
        .filter((row) => !NOT_A_FORM.has(row.key))
        .map((row) => ({ row, words: searchWords(row.value) })),
    };
  });
}

/** How close a match is. Lower sorts first. */
const Rank = {
  wholeText: 0,
  wholeWord: 1,
  wordStart: 2,
  insideWord: 3,
  otherForm: 4,
} as const;

/** The closest way `queryWord` sits in any of `words`, or null when it is in none. */
function rankInWords(queryWord: string, words: readonly string[]): number | null {
  let best: number | null = null;
  for (const word of words) {
    const at = word.indexOf(queryWord);
    if (at === -1) {
      continue;
    }
    let rank: number = Rank.insideWord;
    if (at === 0) {
      rank = word.length === queryWord.length ? Rank.wholeWord : Rank.wordStart;
    }
    if (best === null || rank < best) {
      best = rank;
    }
  }
  return best;
}

export interface CardSearchHit {
  card: Card;
  /**
   * The form that matched when the headline and meaning did not (a plural, a
   * present tense), so the result can show why it is there.
   */
  matchedForm: CardDetailRow | null;
}

function matchCard(
  entry: IndexedCard,
  queryWords: readonly string[],
  wholeQuery: string,
): { rank: number; matchedForm: CardDetailRow | null } | null {
  if (entry.headline === wholeQuery || entry.meaning === wholeQuery) {
    return { rank: Rank.wholeText, matchedForm: null };
  }
  // The weakest word decides, so a card only ranks as a whole-word match when
  // every word of the query is one.
  let rank: number = Rank.wholeWord;
  let matchedForm: CardDetailRow | null = null;
  for (const queryWord of queryWords) {
    const main = rankInWords(queryWord, entry.mainWords);
    if (main !== null) {
      rank = Math.max(rank, main);
      continue;
    }
    const form = entry.forms.find(({ words }) => rankInWords(queryWord, words) !== null);
    if (form === undefined) {
      return null;
    }
    rank = Rank.otherForm;
    matchedForm ??= form.row;
  }
  return { rank, matchedForm };
}

/**
 * Cards matching every word of the query, closest first: the whole headline
 * or meaning, then whole words, word starts, inside a word, and last a match
 * through another form. Ties keep the order of the collection. A query with
 * no letters or digits finds nothing.
 */
export function searchCards(index: CardSearchIndex, query: string): CardSearchHit[] {
  const queryWords = searchWords(query);
  if (queryWords.length === 0) {
    return [];
  }
  const wholeQuery = queryWords.join(' ');
  const ranked: { hit: CardSearchHit; rank: number; order: number }[] = [];
  index.forEach((entry, order) => {
    const match = matchCard(entry, queryWords, wholeQuery);
    if (match !== null) {
      ranked.push({
        hit: { card: entry.card, matchedForm: match.matchedForm },
        rank: match.rank,
        order,
      });
    }
  });
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.map(({ hit }) => hit);
}
