/**
 * @jest-environment jsdom
 */
import { consumeGisRedirectResult, shouldPreferGisRedirect } from '../src/lib/gisRedirectAuth';

describe('gisRedirectAuth', () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: () => ({
        matches: false,
        media: '',
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  });

  it('prefer redirect only in standalone', () => {
    expect(shouldPreferGisRedirect()).toBe(false);
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (q: string) => ({
        matches: q.includes('standalone'),
        media: q,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    expect(shouldPreferGisRedirect()).toBe(true);
  });

  it('consumes access_token from hash and clears it', () => {
    sessionStorage.setItem('kadalas_gis_oauth_state', 'abc');
    window.history.replaceState(
      {},
      '',
      '/#access_token=ya29.test&token_type=Bearer&expires_in=3600&state=abc',
    );
    const result = consumeGisRedirectResult();
    expect(result?.accessToken).toBe('ya29.test');
    expect(result?.expiresIn).toBe(3600);
    expect(window.location.hash).toBe('');
  });
});
