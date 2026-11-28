/**
 * Fallback Google OAuth implicit (token) redirect for standalone PWA,
 * where GIS popups are often blocked.
 */
import { isStandaloneDisplay, isWebPlatform } from './pwaInstall';

/** Keep in sync with services/config GOOGLE_SCOPES — local copy avoids Jest ESM of expo-constants. */
const GOOGLE_SCOPES = [
  'openid',
  'profile',
  'email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/drive.file',
] as const;

const STATE_KEY = 'kadalas_gis_oauth_state';
const RESULT_KEY = 'kadalas_gis_oauth_result';

export function shouldPreferGisRedirect(): boolean {
  return isWebPlatform() && isStandaloneDisplay();
}

export function beginGisRedirectLogin(clientId: string, loginHint?: string | null): void {
  if (!isWebPlatform()) throw new Error('Redirect sign-in is web-only');
  const state = `kadalas_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  try {
    sessionStorage.setItem(STATE_KEY, state);
  } catch {
    /* ignore */
  }
  const redirectUri = `${window.location.origin}/`;
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: GOOGLE_SCOPES.join(' '),
    include_granted_scopes: 'true',
    state,
    prompt: 'consent',
  });
  if (loginHint) params.set('login_hint', loginHint);
  window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
}

/** Parse #access_token=… from redirect back into the SPA. */
export function consumeGisRedirectResult(): {
  accessToken: string;
  expiresIn: number;
} | null {
  if (!isWebPlatform()) return null;
  const hash = window.location.hash?.replace(/^#/, '') || '';
  if (!hash.includes('access_token=')) {
    // Also check session stash (if we already consumed once this session)
    try {
      const raw = sessionStorage.getItem(RESULT_KEY);
      if (!raw) return null;
      sessionStorage.removeItem(RESULT_KEY);
      return JSON.parse(raw) as { accessToken: string; expiresIn: number };
    } catch {
      return null;
    }
  }

  const params = new URLSearchParams(hash);
  const accessToken = params.get('access_token');
  const state = params.get('state');
  const expiresIn = Number(params.get('expires_in') || '3600');
  const error = params.get('error');

  // Clear hash from address bar
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    window.history.replaceState({}, '', url.pathname + url.search);
  } catch {
    /* ignore */
  }

  if (error || !accessToken) return null;

  try {
    const expected = sessionStorage.getItem(STATE_KEY);
    if (expected && state && expected !== state) return null;
    sessionStorage.removeItem(STATE_KEY);
  } catch {
    /* ignore */
  }

  return { accessToken, expiresIn: Number.isFinite(expiresIn) ? expiresIn : 3600 };
}
