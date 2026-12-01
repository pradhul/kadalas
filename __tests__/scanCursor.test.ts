import {
  resolveIncrementalCursor,
  SCAN_CURSOR_OVERLAP_SECONDS,
  SCAN_CURSOR_REPAIR_REWIND_MS,
  toGmailAfterEpochSeconds,
} from '../src/lib/scanCursor';
import { buildScanGmailQuery } from '../src/lib/scanPipeline';

describe('scanCursor — toGmailAfterEpochSeconds', () => {
  it('subtracts 48h overlap by default for Gmail after:', () => {
    const iso = '2026-01-15T12:00:00.000Z';
    const epoch = toGmailAfterEpochSeconds(iso, SCAN_CURSOR_OVERLAP_SECONDS);
    const plain = toGmailAfterEpochSeconds(iso, 0);
    expect(epoch).toBe(plain - SCAN_CURSOR_OVERLAP_SECONDS);
    expect(SCAN_CURSOR_OVERLAP_SECONDS).toBe(48 * 60 * 60);
  });

  it('never returns negative epoch', () => {
    expect(toGmailAfterEpochSeconds('1970-01-01T00:00:00.000Z', SCAN_CURSOR_OVERLAP_SECONDS)).toBe(0);
  });
});

describe('scanCursor — resolveIncrementalCursor legacy repair', () => {
  const nowMs = Date.parse('2026-12-01T00:00:00.000Z');

  it('uses scanCursorAt when present (no rewind)', () => {
    const r = resolveIncrementalCursor(
      { scanCursorAt: '2026-11-01T00:00:00.000Z', lastScanAt: '2026-11-20T00:00:00.000Z' },
      nowMs,
    );
    expect(r.cursorIso).toBe('2026-11-01T00:00:00.000Z');
    expect(r.repaired).toBe(false);
    expect(r.fromLegacy).toBe(false);
  });

  it('rewinds 30 days once for legacy lastScanAt without scanCursorAt', () => {
    const lastScanAt = '2026-10-15T00:00:00.000Z';
    const r = resolveIncrementalCursor({ lastScanAt }, nowMs);
    expect(r.repaired).toBe(true);
    expect(r.fromLegacy).toBe(true);
    const expected = new Date(
      Math.max(0, Date.parse(lastScanAt) - SCAN_CURSOR_REPAIR_REWIND_MS),
    ).toISOString();
    expect(r.cursorIso).toBe(expected);
  });
});

describe('scanCursor — buildScanGmailQuery incremental', () => {
  it('uses after:<unix epoch digits> not YYYY/MM/DD', () => {
    const sinceIso = '2026-01-15T00:00:00.000Z';
    const q = buildScanGmailQuery({ mode: 'incremental', sinceIso });
    const epoch = toGmailAfterEpochSeconds(sinceIso, SCAN_CURSOR_OVERLAP_SECONDS);
    expect(q).toMatch(new RegExp(`after:${epoch}(?:\\s|$)`));
    expect(q).not.toMatch(/after:20\d{2}\/\d{2}\/\d{2}/);
    expect(q).toMatch(/has:attachment/);
    expect(q).toMatch(/in:anywhere/);
  });
});

describe('scanCursor — Swathi-style health mail after cursor', () => {
  /** Message on 2026-11-30 should fall inside incremental window when cursor is earlier in Nov. */
  it('epoch after: window includes 2026-11-30 when cursor is 2026-11-01', () => {
    const cursorIso = '2026-11-01T00:00:00.000Z';
    const query = buildScanGmailQuery({ mode: 'incremental', sinceIso: cursorIso });
    const afterSec = toGmailAfterEpochSeconds(cursorIso, SCAN_CURSOR_OVERLAP_SECONDS);
    expect(query).toContain(`after:${afterSec}`);

    const messageMs = Date.parse('2026-11-30T08:00:00.000Z');
    expect(messageMs / 1000).toBeGreaterThan(afterSec);
  });
});