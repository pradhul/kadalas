import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../constants/theme';
import { usePwaInstall } from '../context/PwaInstallContext';

/** Global "New version available" toast — mount once near root. */
export function PwaUpdateBanner() {
  const { updateAvailable, applyUpdate } = usePwaInstall();
  if (Platform.OS !== 'web' || !updateAvailable) return null;
  return (
    <View style={styles.updateBar} testID="pwa-update-banner">
      <Text style={styles.updateText}>New version available</Text>
      <Pressable onPress={applyUpdate} style={styles.reloadBtn} testID="pwa-reload">
        <Text style={styles.reloadText}>Reload</Text>
      </Pressable>
    </View>
  );
}

/** One-time Home install banner. */
export function PwaInstallHomeBanner() {
  const { showHomeBanner, needsIosHint, canInstall, promptInstall, dismissBanner } = usePwaInstall();
  if (!showHomeBanner) return null;

  return (
    <View style={styles.homeBanner} testID="pwa-install-banner">
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.homeTitle}>Install Kadalas</Text>
        <Text style={styles.homeBody}>
          {needsIosHint
            ? 'On iPhone: tap Share, then Add to Home Screen.'
            : 'Add to your home screen for quick access — works offline for the app shell.'}
        </Text>
      </View>
      {!needsIosHint && canInstall ? (
        <Pressable
          style={styles.installBtn}
          onPress={() => void promptInstall()}
          testID="pwa-install-banner-btn"
        >
          <Text style={styles.installBtnText}>Install</Text>
        </Pressable>
      ) : null}
      <Pressable onPress={dismissBanner} hitSlop={8} testID="pwa-install-banner-dismiss">
        <Text style={styles.dismiss}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

/** Compact Install app control for sidebar footer / settings. */
export function PwaInstallButton({ compact }: { compact?: boolean }) {
  const { showInstallUi, needsIosHint, canInstall, promptInstall } = usePwaInstall();
  if (!showInstallUi) return null;

  if (needsIosHint) {
    return (
      <View style={[styles.iosHint, compact && styles.iosHintCompact]} testID="pwa-ios-hint">
        <Text style={styles.iosTitle}>Install on iPhone</Text>
        <Text style={styles.iosBody}>Share → Add to Home Screen</Text>
      </View>
    );
  }

  if (!canInstall) return null;

  return (
    <Pressable
      style={[styles.sidebarBtn, compact && styles.sidebarBtnCompact]}
      onPress={() => void promptInstall()}
      testID="pwa-install-button"
    >
      <Text style={styles.sidebarBtnText}>Install app</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  updateBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.primary,
  },
  updateText: { ...typography.body, color: colors.onPrimary, flex: 1 },
  reloadBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.onPrimary,
  },
  reloadText: { ...typography.bodyStrong, color: colors.primary },
  homeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.primaryContainer,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  homeTitle: { ...typography.bodyStrong, color: colors.onPrimaryContainer },
  homeBody: { ...typography.caption, color: colors.inkMuted },
  installBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderRadius: radii.sm,
  },
  installBtnText: { ...typography.bodyStrong, color: colors.onPrimary },
  dismiss: { ...typography.caption, color: colors.inkMuted },
  sidebarBtn: {
    marginTop: spacing.sm,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: radii.sm,
    paddingVertical: 8,
    alignItems: 'center',
    backgroundColor: colors.surface,
  },
  sidebarBtnCompact: { marginTop: spacing.xs },
  sidebarBtnText: { ...typography.bodyStrong, color: colors.primary },
  iosHint: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.sm,
    backgroundColor: colors.primaryContainer,
  },
  iosHintCompact: { marginTop: spacing.xs },
  iosTitle: { ...typography.bodyStrong, color: colors.onPrimaryContainer },
  iosBody: { ...typography.caption, color: colors.inkMuted },
});
