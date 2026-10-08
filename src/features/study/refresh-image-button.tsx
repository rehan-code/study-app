import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import {
  invalidateAllCardQueries,
  invalidateCardImageUrl,
} from '@/features/library/query-invalidation';
import { NewPictureDialog } from '@/features/study/new-picture-dialog';
import { useTheme } from '@/hooks/use-theme';
import { generateCardImage } from '@/lib/api';

const ICON_SIZE = 18;
/** Transparent room around the icon so the target is finger sized without drawing a button. */
const TOUCH_PADDING = Spacing.two;

export interface RefreshImageButtonProps {
  cardId: string;
  /** Replaces the current picture when true; makes the card's first one when false. */
  hasImage: boolean;
  /** The deck's tap gesture. This one blocks it, so pressing the icon never flips the card. */
  deckTapGesture: GestureType;
  /** Storage path of the picture now on the card. */
  onImageReady: (path: string) => void;
}

/**
 * Corner of the card back: makes the card a picture, or swaps its picture for a
 * fresh one. Pressing it asks first, so the learner can type an idea for the
 * picture or just confirm the usual one.
 */
export function RefreshImageButton({
  cardId,
  hasImage,
  deckTapGesture,
  onImageReady,
}: RefreshImageButtonProps) {
  const theme = useTheme();
  const queryClient = useQueryClient();
  const [pressed, setPressed] = useState(false);
  const [asking, setAsking] = useState(false);

  const generate = useMutation({
    mutationFn: (idea: string | null) => generateCardImage(cardId, idea),
    onSuccess: (result) => {
      onImageReady(result.path);
      // A new picture overwrites the same storage path, so only a fresh signed URL shows it.
      // A first picture changes the card row itself, and the missing-pictures count with it.
      return hasImage
        ? invalidateCardImageUrl(queryClient, result.path)
        : invalidateAllCardQueries(queryClient);
    },
  });

  const ask = () => {
    if (generate.isPending) {
      return;
    }
    setAsking(true);
  };

  const makeImage = (idea: string | null) => {
    setAsking(false);
    generate.mutate(idea);
  };

  const tap = Gesture.Tap()
    // The callbacks read React state and the mutation, so they belong on the JS thread.
    .runOnJS(true)
    .maxDuration(300)
    .blocksExternalGesture(deckTapGesture)
    .onBegin(() => {
      setPressed(true);
    })
    .onFinalize(() => {
      setPressed(false);
    })
    .onEnd((_event, success) => {
      if (success) {
        ask();
      }
    });

  return (
    <>
      <GestureDetector gesture={tap}>
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={hasImage ? 'Make a new picture' : 'Make a picture'}
          accessibilityState={{ busy: generate.isPending }}
          // VoiceOver activation never reaches the gesture handler.
          onAccessibilityTap={ask}
          style={[styles.corner, { opacity: pressed ? 0.4 : 1 }]}
        >
          {generate.isPending ? (
            <ActivityIndicator size="small" color={theme.textSecondary} />
          ) : (
            <SymbolView
              name={hasImage ? 'arrow.clockwise' : 'sparkles'}
              size={ICON_SIZE}
              tintColor={theme.textSecondary}
            />
          )}
        </View>
      </GestureDetector>
      {generate.isError && (
        <ThemedText type="small" themeColor="danger" style={styles.error}>
          {generate.error.message}
        </ThemedText>
      )}
      <NewPictureDialog
        visible={asking}
        hasImage={hasImage}
        onClose={() => {
          setAsking(false);
        }}
        onSubmit={makeImage}
      />
    </>
  );
}

const styles = StyleSheet.create({
  corner: {
    position: 'absolute',
    top: -TOUCH_PADDING,
    right: -TOUCH_PADDING,
    padding: TOUCH_PADDING,
  },
  error: {
    textAlign: 'center',
  },
});
