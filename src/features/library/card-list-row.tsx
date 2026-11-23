import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { cardHeadline, type Card, type CardDetailRow } from '@/domain/cards';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { ArabicText } from '@/components/arabic-text';
import { Badge } from '@/components/badge';

export interface CardListRowProps {
  card: Card;
  due?: boolean;
  onPress: () => void;
  /** The lesson the card is in, for lists that mix lessons. */
  lessonName?: string;
  /** Another form of the word to show under the meaning, e.g. the plural a search matched. */
  form?: CardDetailRow;
}

/** A tappable card row: Arabic headline, meaning subtitle, and lesson and due badges. */
export function CardListRow({ card, due = false, onPress, lessonName, form }: CardListRowProps) {
  const theme = useTheme();

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.backgroundSelected : 'transparent' },
      ]}
    >
      <View style={styles.textColumn}>
        <ArabicText variant="compact" align="left" numberOfLines={1}>
          {cardHeadline(card)}
        </ArabicText>
        <Text style={[styles.meaning, { color: theme.textSecondary }]} numberOfLines={1}>
          {card.meaning}
        </Text>
        {form !== undefined && (
          <View style={styles.formLine}>
            <Text style={[styles.formLabel, { color: theme.textSecondary }]}>{form.label}</Text>
            <View style={styles.formValue}>
              <ArabicText
                variant="compact"
                align="left"
                themeColor="textSecondary"
                numberOfLines={1}
              >
                {form.value}
              </ArabicText>
            </View>
          </View>
        )}
      </View>
      {lessonName !== undefined && (
        <View style={styles.lessonBadge}>
          <Badge label={lessonName} />
        </View>
      )}
      {due && <Badge label="Due" tone="accent" />}
      <SymbolView
        name="chevron.right"
        size={14}
        weight="semibold"
        tintColor={theme.textSecondary}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 64,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
  },
  textColumn: {
    flex: 1,
  },
  meaning: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: 500,
  },
  formLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  formLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: 600,
  },
  formValue: {
    flexShrink: 1,
  },
  // A long lesson name truncates inside the badge before it squeezes the word.
  lessonBadge: {
    flexShrink: 1,
    maxWidth: '40%',
  },
});
