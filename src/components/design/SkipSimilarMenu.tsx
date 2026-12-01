import React, { memo, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../../constants/theme';
import {
  buildSkipSimilarOptions,
  ruleMatchesCandidate,
  SkipRuleCriteria,
  SkipSimilarOptionId,
} from '../../lib/skipRules';
import type { ScanCandidate } from '../../types/document';

export const SkipSimilarMenu = memo(function SkipSimilarMenu({
  seed,
  pending,
  onConfirm,
  compact,
  testID,
}: {
  seed: ScanCandidate;
  pending: ScanCandidate[];
  onConfirm: (optionIds: SkipSimilarOptionId[]) => void;
  compact?: boolean;
  testID?: string;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => buildSkipSimilarOptions(seed, pending), [seed, pending]);
  const [selected, setSelected] = useState<SkipSimilarOptionId[]>(() =>
    options[0] ? [options[0].id] : [],
  );

  const openMenu = () => {
    const opts = buildSkipSimilarOptions(seed, pending);
    setSelected(opts[0] ? [opts[0].id] : []);
    setOpen(true);
  };

  const toggle = (id: SkipSimilarOptionId) => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const matchCount = useMemo(() => {
    if (!selected.length) return 0;
    const criteria: SkipRuleCriteria = {};
    for (const opt of options) {
      if (!selected.includes(opt.id)) continue;
      if (opt.id === 'fromExact') criteria.fromExact = opt.value;
      else if (opt.id === 'fromDomain') criteria.fromDomain = opt.value.replace(/^@/, '');
      else if (opt.id === 'subjectPattern') criteria.subjectPattern = opt.value;
      else if (opt.id === 'filenamePattern') criteria.filenamePattern = opt.value;
      else if (opt.id === 'typeLabel') criteria.typeLabel = opt.value;
    }
    return pending.filter(
      (c) =>
        (c.status === 'pending' || c.status === 'needs_subject_confirm') &&
        ruleMatchesCandidate(criteria, c),
    ).length;
  }, [selected, options, pending]);

  return (
    <>
      <Pressable
        onPress={openMenu}
        hitSlop={8}
        testID={testID || 'skip-similar-trigger'}
        accessibilityLabel="Skip similar"
      >
        <Text style={compact ? styles.triggerCompact : styles.trigger}>
          {compact ? 'Similar…' : 'Skip similar…'}
        </Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation?.()}>
            <Text style={styles.title}>Skip similar</Text>
            <Text style={styles.sub}>Combine filters · Shift+S</Text>
            {options.map((opt) => {
              const on = selected.includes(opt.id);
              return (
                <Pressable
                  key={opt.id}
                  style={[styles.row, on && styles.rowOn]}
                  onPress={() => toggle(opt.id)}
                  testID={`skip-similar-opt-${opt.id}`}
                >
                  <View style={[styles.check, on && styles.checkOn]} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowLabel}>{opt.label}</Text>
                    <Text style={styles.rowValue} numberOfLines={2}>
                      {opt.value}
                    </Text>
                  </View>
                  <Text style={styles.count}>{opt.matchCount}</Text>
                </Pressable>
              );
            })}
            <View style={styles.actions}>
              <Pressable onPress={() => setOpen(false)}>
                <Text style={styles.cancel}>Cancel</Text>
              </Pressable>
              <Pressable
                style={[styles.confirm, !selected.length && styles.confirmDisabled]}
                disabled={!selected.length}
                testID="skip-similar-confirm"
                onPress={() => {
                  setOpen(false);
                  onConfirm(selected);
                }}
              >
                <Text style={styles.confirmText}>
                  Skip {Math.max(matchCount, 1)} matching
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
});

const styles = StyleSheet.create({
  trigger: { ...typography.body, color: colors.inkMuted },
  triggerCompact: { ...typography.caption, color: colors.inkMuted },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    padding: spacing.lg,
    gap: spacing.sm,
    maxWidth: 440,
    width: '100%',
    alignSelf: 'center',
  },
  title: { ...typography.h3, color: colors.ink },
  sub: { ...typography.caption, color: colors.inkMuted, marginBottom: spacing.sm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.sm,
  },
  rowOn: { backgroundColor: colors.primaryContainer },
  check: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.inkMuted,
  },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  rowLabel: { ...typography.bodyStrong, color: colors.ink },
  rowValue: { ...typography.caption, color: colors.inkMuted },
  count: { ...typography.bodyStrong, color: colors.inkMuted, minWidth: 28, textAlign: 'right' },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: spacing.lg,
    marginTop: spacing.md,
  },
  cancel: { ...typography.body, color: colors.inkMuted },
  confirm: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.sm,
  },
  confirmDisabled: { opacity: 0.4 },
  confirmText: { ...typography.bodyStrong, color: '#fff' },
});
