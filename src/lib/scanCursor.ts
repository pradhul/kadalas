/**
 * Mailbox scan cursor — independent of approve/save.
 * Approvals must never advance this; only a finished Gmail listing does,
 * and the stored value is the time that scan STARTED.
 */

export const SCAN_CURSOR_OVERLAP_SECONDS = 48 * 60 * 60; // 2 days
export const SCAN_CURSOR_REPAIR_REWIND_MS = 30 * 24 * 60 * 60 * 1000;

export type ScanCursorFields = {
  scanCursorAt?: string | null;
  lastScanAt?: string | null;
  /** Set once after migrating a legacy lastScanAt-derived cursor. */
  scanCursorRepaired?: boolean;
};

/** Prefer scanCursorAt; fall back to lastScanAt for older vaults. */
export function readScanCursor(index: ScanCursorFields | null | undefined): string | null {
  if (!index) return null;
  if (index.scanCursorAt) return index.scanCursorAt;
  return index.lastScanAt ?? null;
}

/**
 * Cursor used for the next incremental query.
 * On first upgrade (legacy lastScanAt, no scanCursorAt), rewind 30 days so
 * mail missed while approvals bumped the cursor is re-listed (deduped).
 */
export function resolveIncrementalCursor(
  index: ScanCursorFields | null | undefined,
  nowMs: number = Date.now(),
): { cursorIso: string | null; repaired: boolean; fromLegacy: boolean } {
  if (!index) return { cursorIso: null, repaired: false, fromLegacy: false };

  if (index.scanCursorAt) {
    return { cursorIso: index.scanCursorAt, repaired: false, fromLegacy: false };
  }

  if (index.lastScanAt) {
    // Legacy: rewind once so Nov misses (etc.) are recovered
    const t = Date.parse(index.lastScanAt);
    if (!Number.isFinite(t)) {
      return { cursorIso: null, repaired: false, fromLegacy: true };
    }
    const repairedIso = new Date(Math.max(0, t - SCAN_CURSOR_REPAIR_REWIND_MS)).toISOString();
    // Don't rewind into the future relative to now
    const capped = Math.min(Date.parse(repairedIso), nowMs);
    return {
      cursorIso: new Date(capped).toISOString(),
      repaired: true,
      fromLegacy: true,
    };
  }

  return { cursorIso: null, repaired: false, fromLegacy: false };
}

/** Gmail `after:<unix seconds>` (timezone-safe). Optional overlap subtracts seconds. */
export function toGmailAfterEpochSeconds(
  isoOrDate: string | Date,
  overlapSeconds: number = 0,
): number {
  const ms = typeof isoOrDate === 'string' ? Date.parse(isoOrDate) : isoOrDate.getTime();
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.floor(ms / 1000) - overlapSeconds);
}

export function formatScanCursorIst(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(d) + ' IST';
  } catch {
    return d.toLocaleString() + ' IST';
  }
}

/** Keep the later of two ISO cursors. */
export function maxIso(a?: string | null, b?: string | null): string | null {
  const ta = a ? Date.parse(a) : NaN;
  const tb = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(ta) && !Number.isFinite(tb)) return null;
  if (!Number.isFinite(ta)) return b ?? null;
  if (!Number.isFinite(tb)) return a ?? null;
  return ta >= tb ? a! : b!;
}
