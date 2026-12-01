import {
  resolveIncrementalCursor,
  SCAN_CURSOR_OVERLAP_SECONDS,
  SCAN_CURSOR_REPAIR_REWIND_MS,
  toGmailAfterEpochSeconds,
} from '../src/lib/scanCursor';
import { buildScanGmailQuery } from '../src/lib/scanPipeline';

describe('scan cursor', () => {
  it('uses epoch seconds with overlap for Gmail after:', () => {
    const iso = '2026-11-30T10:00:00.000Z';
    const epoch = toGmailAfterEpochSeconds(iso, SCAN_CURSOR_OVERLAP_SECONDS);
    const expected = Math.floor(Date.parse(iso) / 1000) - SCAN_CURSOR_OVERLAP_SECONDS;
    expect(epoch).toBe(expected);
  });

  it('rewinds 30 days for legacy lastScanAt without scanCursorAt', () => {
    const last = '2026-11-28T12:00:00.000Z';
    const now = Date.parse('2026-11-30T12:00:00.000Z');
    const resolved = resolveIncrementalCursor(
      { lastScanAt: last, scanCursorAt: null },
      now,
    );
    expect(resolved.repaired).toBe(true);
    expect(resolved.fromLegacy).toBe(true);
    expect(Date.parse(resolved.cursorIso!)).toBe(Date.parse(last) - SCAN_CURSOR_REPAIR_REWIND_MS);
  });

  it('does not rewind when scanCursorAt is set', () => {
    const cursor = '2026-11-20T00:00:00.000Z';
    const resolved = resolveIncrementalCursor({
      scanCursorAt: cursor,
      lastScanAt: '2026-11-28T00:00:00.000Z',
    });
    expect(resolved.repaired).toBe(false);
    expect(resolved.cursorIso).toBe(cursor);
  });

  it('buildScanGmailQuery incremental uses after:<epoch> not YYYY/MM/DD', () => {
    const q = buildScanGmailQuery({
      mode: 'incremental',
      sinceIso: '2026-11-28T18:30:00.000Z',
    });
    expect(q).toMatch(/after:\d{9,}/);
    expect(q).not.toMatch(/after:\d{4}\/\d{2}\/\d{2}/);
  });

  it('includes Swathi-day mail when cursor is before 30 Nov IST morning', () => {
    // Cursor at end of 29 Nov IST (~18:30 UTC 29 Nov) should still list 30 Nov 04:00 UTC mail via overlap
    const cursor = '2026-11-29T18:30:00.000Z';
    const q = buildScanGmailQuery({ mode: 'incremental', sinceIso: cursor });
    const m = /after:(\d+)/.exec(q);
    expect(m).toBeTruthy();
    const afterMs = Number(m![1]) * 1000;
    const swathi = Date.parse('2026-11-30T04:00:00.000Z');
    expect(swathi).toBeGreaterThan(afterMs);
  });
});
