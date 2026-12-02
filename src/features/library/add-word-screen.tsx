import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';

import { cardHeadline, FIELD_LABELS, parseCardFields } from '@/domain/cards';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { fillWord, generateCardImage, type FillableCardType } from '@/lib/api';
import { createCard } from '@/lib/queries';
import { useSettings } from '@/lib/stores';

import { ArabicText } from '@/components/arabic-text';
import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { ListRow } from '@/components/list-row';
import { Screen } from '@/components/screen';
import { Surface } from '@/components/surface';
import { TextField } from '@/components/text-field';
import {
  describeCardDraftProblem,
  validateCardDraft,
  type CardDraft,
} from '@/features/library/card-draft';
import { DetailHeader } from '@/features/library/detail-header';
import { NO_LESSON_NAME } from '@/features/library/lesson-summaries';
import {
  invalidateAllCardQueries,
  invalidateLessonQueries,
} from '@/features/library/query-invalidation';
import { Section } from '@/features/library/section';
import {
  applyAutofill,
  autofillRequestFields,
  canAutofill,
  countAutofillChanges,
  DEFAULT_ADDED_WORD_LESSON,
  describeAutofillResult,
  emptyWordDraft,
  hasDraftContent,
} from '@/features/library/word-autofill';
import { generateImagesForCards } from '@/features/scan/generate-card-images';
import { LessonPicker } from '@/features/scan/lesson-picker';

const NOTE_FIELD_KEY = 'note';

const KIND_OPTIONS: readonly { type: FillableCardType; label: string }[] = [
  { type: 'vocab', label: 'Noun' },
  { type: 'verb', label: 'Verb' },
];

type WordDrafts = Record<FillableCardType, CardDraft>;

interface AutofillRequest {
  type: FillableCardType;
  sent: CardDraft;
}

interface SaveRequest {
  type: FillableCardType;
  draft: CardDraft;
  lessonName: string | null;
}

interface AddedWord {
  cardId: string;
  headline: string;
  lessonName: string | null;
}

function emptyDrafts(): WordDrafts {
  return { vocab: emptyWordDraft('vocab'), verb: emptyWordDraft('verb') };
}

export function AddWordScreen() {
  const router = useRouter();
  const theme = useTheme();
  const queryClient = useQueryClient();
  const [type, setType] = useState<FillableCardType>('vocab');
  // One draft per kind, so trying the other kind and coming back loses nothing.
  const [drafts, setDrafts] = useState<WordDrafts>(emptyDrafts);
  const [lessonName, setLessonName] = useState<string | null>(DEFAULT_ADDED_WORD_LESSON);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [autofillResult, setAutofillResult] = useState<{
    type: FillableCardType;
    message: string;
  } | null>(null);
  const [added, setAdded] = useState<AddedWord | null>(null);

  const draft = drafts[type];
  const problem = validateCardDraft(type, draft);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/library');
    }
  };

  const autofillMutation = useMutation({
    mutationFn: ({ type: kind, sent }: AutofillRequest) =>
      fillWord(kind, autofillRequestFields(kind, sent), sent.meaning),
    onSuccess: (filled, { type: kind, sent }) => {
      setDrafts((current) => ({
        ...current,
        [kind]: applyAutofill(kind, sent, current[kind], filled),
      }));
      setAutofillResult({
        type: kind,
        message: describeAutofillResult(countAutofillChanges(kind, sent, filled)),
      });
    },
  });

  const saveMutation = useMutation({
    mutationFn: async ({ type: kind, draft: input, lessonName: lesson }: SaveRequest) => {
      const currentProblem = validateCardDraft(kind, input);
      if (currentProblem !== null) {
        throw new Error(describeCardDraftProblem(currentProblem));
      }
      const typed = parseCardFields(kind, input.fields);
      const cardId = await createCard({
        type: kind,
        fields: typed.fields,
        meaning: input.meaning.trim(),
        lessonName: lesson,
      });
      return { cardId, headline: cardHeadline(typed), lessonName: lesson };
    },
    onSuccess: async (saved, { type: kind }) => {
      if (useSettings.getState().aiImagesEnabled) {
        // Fire and forget, as after a scan: the picture fills in on its own.
        void generateImagesForCards([saved.cardId], {
          generate: generateCardImage,
          onImageReady: () => {
            void invalidateAllCardQueries(queryClient);
          },
        });
      }
      await Promise.all([
        invalidateLessonQueries(queryClient),
        invalidateAllCardQueries(queryClient),
      ]);
      setDrafts((current) => ({ ...current, [kind]: emptyWordDraft(kind) }));
      setAutofillResult(null);
      autofillMutation.reset();
      setAdded(saved);
    },
  });

  const setField = (key: string, text: string) => {
    if (saveMutation.isError) {
      saveMutation.reset();
    }
    setDrafts((current) => ({
      ...current,
      [type]: { ...current[type], fields: { ...current[type].fields, [key]: text } },
    }));
  };

  const setMeaning = (text: string) => {
    if (saveMutation.isError) {
      saveMutation.reset();
    }
    setDrafts((current) => ({ ...current, [type]: { ...current[type], meaning: text } }));
  };

  const autofill = () => {
    setAutofillResult(null);
    autofillMutation.mutate({ type, sent: draft });
  };

  // A result for the other kind's draft stays with that draft.
  const autofillRanHere = autofillMutation.variables?.type === type;
  const autofillError = autofillRanHere ? (autofillMutation.error?.message ?? null) : null;
  const autofillMessage = autofillResult?.type === type ? autofillResult.message : null;
  // The note goes last, after the meaning: it is free text, not one of the word's forms.
  const formLabels = FIELD_LABELS[type].filter((def) => def.key !== NOTE_FIELD_KEY);
  const noteLabel = FIELD_LABELS[type].find((def) => def.key === NOTE_FIELD_KEY);

  return (
    <Screen padded={false}>
      <View style={styles.headerBox}>
        <DetailHeader title="Add a word" onBack={goBack} />
      </View>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {added !== null && (
            <Surface style={styles.addedRow}>
              <SymbolView name="checkmark.circle.fill" size={22} tintColor={theme.success} />
              <View style={styles.addedText}>
                <ArabicText variant="compact" align="left" numberOfLines={1}>
                  {added.headline}
                </ArabicText>
                <Text style={[styles.secondary, { color: theme.textSecondary }]}>
                  {`Added to ${added.lessonName ?? NO_LESSON_NAME}`}
                </Text>
              </View>
              <Button
                label="Open"
                variant="ghost"
                onPress={() => {
                  router.push(`/card/${added.cardId}`);
                }}
              />
            </Surface>
          )}

          <View style={styles.kindRow}>
            {KIND_OPTIONS.map((option) => (
              <Chip
                key={option.type}
                label={option.label}
                selected={option.type === type}
                onPress={() => {
                  setType(option.type);
                }}
              />
            ))}
          </View>

          <Section title="Forms">
            <View style={styles.column}>
              <Text style={[styles.secondary, { color: theme.textSecondary }]}>
                Type any form you know, then autofill the rest.
              </Text>
              <Button
                label="Autofill the rest"
                icon="sparkles"
                variant="secondary"
                onPress={autofill}
                loading={autofillMutation.isPending}
                disabled={!canAutofill(type, draft) || saveMutation.isPending}
                fullWidth
              />
              {autofillError !== null && (
                <Text style={[styles.hint, { color: theme.danger }]}>{autofillError}</Text>
              )}
              {autofillMessage !== null && (
                <Text style={[styles.hint, { color: theme.textSecondary }]}>{autofillMessage}</Text>
              )}
              {formLabels.map((def) => (
                <TextField
                  key={`${type}-${def.key}`}
                  label={`${def.label} (${def.labelArabic})`}
                  value={draft.fields[def.key] ?? ''}
                  onChangeText={(text) => {
                    setField(def.key, text);
                  }}
                  rtl
                />
              ))}
              <TextField
                label="Meaning"
                value={draft.meaning}
                onChangeText={setMeaning}
                placeholder={type === 'verb' ? 'to write' : 'book'}
              />
              {noteLabel !== undefined && (
                <TextField
                  label={`${noteLabel.label} (${noteLabel.labelArabic})`}
                  value={draft.fields[NOTE_FIELD_KEY] ?? ''}
                  onChangeText={(text) => {
                    setField(NOTE_FIELD_KEY, text);
                  }}
                  multiline
                />
              )}
            </View>
          </Section>

          <Section title="Lesson" padded={false}>
            <ListRow
              title={lessonName ?? NO_LESSON_NAME}
              onPress={() => {
                setPickerVisible(true);
              }}
            />
          </Section>

          {hasDraftContent(draft) && problem !== null && (
            <Text style={[styles.hint, { color: theme.textSecondary }]}>
              {describeCardDraftProblem(problem)}
            </Text>
          )}
          {saveMutation.isError && (
            <Text style={[styles.hint, { color: theme.danger }]}>{saveMutation.error.message}</Text>
          )}
          <Button
            label="Save word"
            size="lg"
            onPress={() => {
              saveMutation.mutate({ type, draft, lessonName });
            }}
            loading={saveMutation.isPending}
            // An autofill landing after the save would fill the next, empty word.
            disabled={problem !== null || autofillMutation.isPending}
            fullWidth
          />
        </ScrollView>
      </KeyboardAvoidingView>
      <LessonPicker
        visible={pickerVisible}
        title="Add to lesson"
        selectedName={lessonName}
        extraNames={[DEFAULT_ADDED_WORD_LESSON]}
        onSelect={(name) => {
          setLessonName(name);
          setPickerVisible(false);
        }}
        onClose={() => {
          setPickerVisible(false);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  headerBox: {
    paddingHorizontal: Spacing.three,
  },
  content: {
    padding: Spacing.three,
    paddingTop: Spacing.one,
    gap: Spacing.four,
  },
  addedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  addedText: {
    flex: 1,
  },
  kindRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  column: {
    gap: Spacing.three,
  },
  secondary: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 500,
  },
  hint: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: 500,
  },
});
