import React, { memo, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { colors, radii, spacing, typography } from '../../constants/theme';
import type { SkipRule, SkipRuleCriteria } from '../../lib/skipRules';
import { describeRule } from '../../lib/skipRules';
import { Button } from '../ui';

export const SkipRulesPanel = memo(function SkipRulesPanel({
  rules,
  onPause,
  onRemove,
  onEdit,
  onViewSkipped,
}: {
  rules: SkipRule[];
  onPause: (ruleId: string, paused: boolean) => void;
  onRemove: (ruleId: string, restoreSkipped: boolean) => void;
  onEdit: (ruleId: string, criteria: SkipRuleCriteria) => void;
  onViewSkipped: (ruleId: string) => void;
}) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SkipRuleCriteria>({});

  const askRemove = (rule: SkipRule) => {
    const finish = (restore: boolean) => {
      setConfirmId(null);
      onRemove(rule.id, restore);
    };
    if (Platform.OS === 'web') {
      setConfirmId(rule.id);
      return;
    }
    Alert.alert('Remove skip rule?', 'Also restore items this rule skipped?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove only', onPress: () => finish(false) },
      { text: 'Remove & restore', style: 'destructive', onPress: () => finish(true) },
    ]);
  };

  const startEdit = (rule: SkipRule) => {
    setEditId(rule.id);
    setDraft({ ...rule.criteria });
  };

  if (!rules.length) {
    return (
      <View style={styles.empty} testID="skip-rules-empty">
        <Text style={styles.meta}>
          No skip rules yet. Use “Skip similar…” on a Review card to create one.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.wrap} testID="skip-rules-panel">
      {rules.map((rule) => (
        <View key={rule.id} style={styles.card} testID={`skip-rule-${rule.id}`}>
          <Text style={styles.title}>{rule.description}</Text>
          <Text style={styles.meta}>
            Created {new Date(rule.createdAt).toLocaleDateString()} · skipped {rule.skippedCount}{' '}
            item{rule.skippedCount === 1 ? '' : 's'}
            {rule.paused ? ' · paused' : ''}
          </Text>
          <View style={styles.actions}>
            <Button
              title={rule.paused ? 'Resume' : 'Pause'}
              variant="secondary"
              onPress={() => onPause(rule.id, !rule.paused)}
            />
            <Button title="Edit" variant="ghost" onPress={() => startEdit(rule)} />
            <Button title="View skipped" variant="ghost" onPress={() => onViewSkipped(rule.id)} />
            <Button title="Remove" variant="ghost" onPress={() => askRemove(rule)} />
          </View>

          {editId === rule.id ? (
            <View style={styles.edit} testID="skip-rule-edit">
              <Text style={styles.meta}>Edit criteria (leave blank to clear)</Text>
              {(
                [
                  ['fromExact', 'Sender email'],
                  ['fromDomain', 'Domain'],
                  ['subjectPattern', 'Subject pattern'],
                  ['filenamePattern', 'Filename pattern'],
                  ['typeLabel', 'Type'],
                ] as const
              ).map(([key, label]) => (
                <View key={key} style={styles.field}>
                  <Text style={styles.fieldLabel}>{label}</Text>
                  <TextInput
                    value={(draft[key] as string) || ''}
                    onChangeText={(v) =>
                      setDraft((d) => {
                        const next = { ...d };
                        if (!v.trim()) delete next[key];
                        else next[key] = v.trim();
                        return next;
                      })
                    }
                    placeholder={label}
                    placeholderTextColor={colors.inkTertiary}
                    style={styles.input}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
              ))}
              <Text style={styles.meta}>Preview: {describeRule(draft)}</Text>
              <View style={styles.actions}>
                <Button
                  title="Save"
                  onPress={() => {
                    onEdit(rule.id, draft);
                    setEditId(null);
                  }}
                />
                <Button title="Cancel" variant="ghost" onPress={() => setEditId(null)} />
              </View>
            </View>
          ) : null}

          {confirmId === rule.id ? (
            <View style={styles.confirm} testID="skip-rule-remove-confirm">
              <Text style={styles.meta}>Also restore skipped items?</Text>
              <View style={styles.actions}>
                <Pressable
                  onPress={() => {
                    setConfirmId(null);
                    onRemove(rule.id, false);
                  }}
                >
                  <Text style={styles.link}>Remove only</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setConfirmId(null);
                    onRemove(rule.id, true);
                  }}
                >
                  <Text style={styles.linkDanger}>Remove & restore</Text>
                </Pressable>
                <Pressable onPress={() => setConfirmId(null)}>
                  <Text style={styles.link}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
});

/** Helper for Settings → navigate to Review with skipped filter. */
export function openReviewSkippedFilter(ruleId?: string) {
  router.push({
    pathname: '/(tabs)/review',
    params: {
      showSkipped: '1',
      ...(ruleId ? { skipRuleId: ruleId } : {}),
    },
  });
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.md },
  empty: { paddingVertical: spacing.sm },
  card: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
    backgroundColor: colors.surface,
  },
  title: { ...typography.bodyStrong, color: colors.ink },
  meta: { ...typography.caption, color: colors.inkMuted },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  confirm: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.sm,
    gap: spacing.sm,
  },
  edit: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.sm,
    gap: spacing.sm,
  },
  field: { gap: 4 },
  fieldLabel: { ...typography.caption, color: colors.inkMuted },
  input: {
    ...typography.body,
    color: colors.ink,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    backgroundColor: colors.surface,
  },
  link: { ...typography.body, color: colors.primary },
  linkDanger: { ...typography.bodyStrong, color: colors.rose },
});
