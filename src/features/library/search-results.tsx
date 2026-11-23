import { Fragment } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { CardSearchHit } from '@/domain/card-search';

import { useTheme } from '@/hooks/use-theme';

import { EmptyState } from '@/components/empty-state';
import { Surface } from '@/components/surface';
import { CardListRow } from '@/features/library/card-list-row';
import { NO_LESSON_NAME } from '@/features/library/lesson-summaries';
import { ListDivider } from '@/features/library/list-divider';

/**
 * A short query matches most of the collection, and drawing every row on each
 * keystroke stalls typing. The closest matches come first, so the cut only
 * drops what a longer query would have dropped anyway.
 */
const MAX_SHOWN = 50;

export interface SearchResultsProps {
  /** Closest match first. */
  hits: readonly CardSearchHit[];
  lessonNamesById: ReadonlyMap<string, string>;
  onOpenCard: (cardId: string) => void;
}

/** The cards a library search found, each with its lesson. */
export function SearchResults({ hits, lessonNamesById, onOpenCard }: SearchResultsProps) {
  const theme = useTheme();

  if (hits.length === 0) {
    return (
      <EmptyState
        icon="magnifyingglass"
        title="No matches"
        message="Try another spelling, or the word in the other language."
      />
    );
  }

  return (
    <>
      <Surface padded={false}>
        {hits.slice(0, MAX_SHOWN).map(({ card, matchedForm }, index) => (
          <Fragment key={card.id}>
            {index > 0 && <ListDivider />}
            <CardListRow
              card={card}
              lessonName={
                card.lessonId === null ? NO_LESSON_NAME : lessonNamesById.get(card.lessonId)
              }
              form={matchedForm ?? undefined}
              onPress={() => {
                onOpenCard(card.id);
              }}
            />
          </Fragment>
        ))}
      </Surface>
      {hits.length > MAX_SHOWN && (
        <Text style={[styles.more, { color: theme.textSecondary }]}>
          Showing the first {MAX_SHOWN}. Keep typing to narrow it down.
        </Text>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  more: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 500,
    textAlign: 'center',
  },
});
