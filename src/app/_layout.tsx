import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import {
  useFonts,
  Manrope_600SemiBold,
  Manrope_700Bold,
} from '@expo-google-fonts/manrope';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
} from '@expo-google-fonts/inter';
import * as SplashScreen from 'expo-splash-screen';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { PwaUpdateBanner } from '../components/PwaBanners';
import { SessionBanner } from '../components/SessionBanner';
import { AuthProvider } from '../context/AuthContext';
import { PwaInstallProvider } from '../context/PwaInstallContext';
import { VaultProvider } from '../context/VaultContext';
import { colors } from '../constants/theme';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Manrope_600SemiBold,
    Manrope_700Bold,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
  });

  useEffect(() => {
    if (fontsLoaded) SplashScreen.hideAsync().catch(() => undefined);
  }, [fontsLoaded]);

  if (!fontsLoaded) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.paper }}>
        <ActivityIndicator color={colors.teal} />
      </View>
    );
  }

  return (
    <ErrorBoundary onGoHome={() => router.replace('/')}>
      <AuthProvider>
        <VaultProvider>
          <PwaInstallProvider>
          <StatusBar style="dark" />
          <View style={{ flex: 1, backgroundColor: colors.paper }}>
            <PwaUpdateBanner />
            {/* Single global reconnect banner — not per-screen */}
            <SessionBanner />
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="sign-in" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="document/[id]" options={{ headerShown: true, title: 'Document', headerTintColor: colors.ink }} />
              <Stack.Screen name="folder/[...path]" options={{ headerShown: true, title: 'Folder', headerTintColor: colors.ink }} />
              <Stack.Screen name="add" options={{ headerShown: true, title: 'Add document', presentation: 'modal', headerTintColor: colors.ink }} />
              <Stack.Screen name="search" options={{ headerShown: true, title: 'Search', headerTintColor: colors.ink }} />
              <Stack.Screen name="scan-review" options={{ headerShown: true, title: 'Scan review', headerTintColor: colors.ink }} />
              <Stack.Screen name="vehicle/[subjectKey]" options={{ headerShown: false }} />
            </Stack>
          </View>
          </PwaInstallProvider>
        </VaultProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
