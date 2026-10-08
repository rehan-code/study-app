import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { TextField } from '@/components/text-field';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { ModalScaffold } from '@/features/library/modal-scaffold';

/** The edge function's cap on an idea; the field stops there instead of failing later. */
const MAX_IDEA_LENGTH = 300;

export interface NewPictureDialogProps {
  visible: boolean;
  /** Only changes the wording: a card with a picture gets a new one, a card without its first. */
  hasImage: boolean;
  onClose: () => void;
  /** The idea as typed, or null when the field was left blank. */
  onSubmit: (idea: string | null) => void;
}

/**
 * Asked before every picture made from the study deck. The idea field is
 * optional and never focused on open, so the usual picture is still two taps
 * with no keyboard in the way.
 */
export function NewPictureDialog({ visible, hasImage, onClose, onSubmit }: NewPictureDialogProps) {
  const [idea, setIdea] = useState('');
  const [wasVisible, setWasVisible] = useState(visible);

  // Start blank each time the dialog opens (adjust-state-during-render pattern).
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setIdea('');
    }
  }

  const trimmed = idea.trim();
  const hasIdea = trimmed.length > 0;
  const plainLabel = hasImage ? 'Make a new picture' : 'Make a picture';

  return (
    <ModalScaffold visible={visible} onClose={onClose}>
      <View style={styles.content}>
        <ThemedText type="default" style={styles.title}>
          {hasImage ? 'New picture' : 'Make a picture'}
        </ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Type an idea for what to draw, or leave it blank for the usual picture.
        </ThemedText>
        <TextField
          value={idea}
          onChangeText={setIdea}
          multiline
          maxLength={MAX_IDEA_LENGTH}
          placeholder="A cat asleep on a red cushion"
        />
        <View style={styles.buttons}>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button
            label={hasIdea ? 'Draw my idea' : plainLabel}
            icon="sparkles"
            onPress={() => {
              onSubmit(hasIdea ? trimmed : null);
            }}
          />
        </View>
      </View>
    </ModalScaffold>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: Spacing.three,
  },
  title: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: 600,
  },
  buttons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.two,
  },
});
