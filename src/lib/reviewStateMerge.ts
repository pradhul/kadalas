/**
 * Union-merge review-state.json copies (local + every Drive duplicate).
 * Skips are a union; restores use tombstones so merges don't resurrect skips.
 * Never deletes Drive files.
 */

import {
  candidateStableKey,
  migrateSkippedKeys,
  SkippedCandidateLike,
} from './attachmentKey';
import { SkipRule } from './skipRules';
import { ReviewState, RestoredTombstone, emptyReviewState } from '../types/review';
import { ScanCandidate } from '../types/document';
import { maxIso } from './scanCursor';

export type ReviewStatePart = {
  state: ReviewState;
  modifiedTime?: string;
  source?: string;
};

export type { RestoredTombstone };

/** Normalize a raw review state: migrate keys, ensure arrays. */
export function normalizeReviewState(raw: ReviewState | null | undefined): ReviewState {
  const base = raw ?? emptyReviewState();
  const candidates = (base.candidates || []) as ScanCandidate[];
  const migrated = migrateSkippedKeys({
    skippedIds: base.skippedIds || [],
    candidates: candidates.map((c) => ({
      gmailMessageId: c.gmailMessageId,
      gmailAttachmentId: c.gmailAttachmentId,
      gmailPartId: c.gmailPartId,
      fileName: c.fileName,
      sizeBytes: c.sizeBytes,
      stableKey: c.stableKey,
    })),
  });

  // Stamp stableKey on candidates
  const stamped = candidates.map((c) => ({
    ...c,
    stableKey: c.stableKey || candidateStableKey(c),
  }));

  return {
    ...base,
    version: 1,
    candidates: stamped,
    skippedIds: migrated.skippedIds,
    restoredIds: base.restoredIds || [],
    skipRules: base.skipRules || [],
  };
}

/**
 * Merge many review states:
 * - skippedIds = union minus restored tombstones
 * - restoredIds = union (latest restoredAt per key)
 * - candidates = by stableKey, newest updated wins for status conflicts (approved > rejected > pending)
 * - skipRules = by id, newest updatedAt; removedAt sticky if any copy removed
 */
export function mergeReviewStates(parts: ReviewStatePart[], nowIso = new Date().toISOString()): ReviewState {
  if (!parts.length) return emptyReviewState(nowIso);

  const normalized = parts.map((p) => ({
    ...p,
    state: normalizeReviewState(p.state),
  }));

  const skipUnion = new Set<string>();
  const restoredMap = new Map<string, string>();
  const rulesById = new Map<string, SkipRule>();
  const candByKey = new Map<string, ScanCandidate>();
  let lastSyncedAt: string | null = null;
  let updatedAt: string | null = null;

  for (const part of normalized) {
    const s = part.state;
    updatedAt = maxIso(updatedAt, s.updatedAt || part.modifiedTime);
    lastSyncedAt = maxIso(lastSyncedAt, s.lastSyncedAt);

    for (const k of s.skippedIds || []) skipUnion.add(k);

    for (const t of s.restoredIds || []) {
      const prev = restoredMap.get(t.key);
      if (!prev || Date.parse(t.restoredAt) >= Date.parse(prev)) {
        restoredMap.set(t.key, t.restoredAt);
      }
    }

    for (const rule of s.skipRules || []) {
      const existing = rulesById.get(rule.id);
      if (!existing) {
        rulesById.set(rule.id, { ...rule });
        continue;
      }
      const newer =
        Date.parse(rule.updatedAt || rule.createdAt) >=
        Date.parse(existing.updatedAt || existing.createdAt)
          ? rule
          : existing;
      const older = newer === rule ? existing : rule;
      rulesById.set(rule.id, {
        ...newer,
        removedAt: newer.removedAt || older.removedAt || null,
        exceptionKeys: [...new Set([...(newer.exceptionKeys || []), ...(older.exceptionKeys || [])])],
        skippedKeys: [...new Set([...(newer.skippedKeys || []), ...(older.skippedKeys || [])])],
        possiblyImportantKeys: [
          ...new Set([...(newer.possiblyImportantKeys || []), ...(older.possiblyImportantKeys || [])]),
        ],
        skippedCount: Math.max(newer.skippedCount || 0, older.skippedCount || 0),
      });
    }

    for (const c of s.candidates || []) {
      const key = c.stableKey || candidateStableKey(c);
      const stamped = { ...c, stableKey: key };
      const prev = candByKey.get(key);
      if (!prev) {
        candByKey.set(key, stamped);
        continue;
      }
      candByKey.set(key, preferCandidate(prev, stamped));
    }
  }

  // Apply tombstones: restored keys leave the skip set
  for (const key of restoredMap.keys()) {
    skipUnion.delete(key);
  }

  const restoredIds: RestoredTombstone[] = [...restoredMap.entries()].map(([key, restoredAt]) => ({
    key,
    restoredAt,
  }));

  return {
    version: 1,
    updatedAt: updatedAt || nowIso,
    candidates: [...candByKey.values()],
    skippedIds: [...skipUnion],
    restoredIds,
    skipRules: [...rulesById.values()],
    lastSyncedAt,
  };
}

function preferCandidate(a: ScanCandidate, b: ScanCandidate): ScanCandidate {
  const rank = (s: string) =>
    s === 'approved' ? 3 : s === 'rejected' ? 2 : s === 'needs_subject_confirm' ? 1 : 0;
  if (rank(b.status) !== rank(a.status)) {
    return rank(b.status) > rank(a.status) ? b : a;
  }
  // Prefer the one with more metadata / later date
  const ta = Date.parse(a.date || '') || 0;
  const tb = Date.parse(b.date || '') || 0;
  return tb >= ta ? { ...a, ...b } : { ...b, ...a };
}

/** Record a restore: add tombstone, remove from skippedIds, clear rejected status. */
export function applyRestore(
  state: ReviewState,
  key: string,
  nowIso = new Date().toISOString(),
): ReviewState {
  const skippedIds = (state.skippedIds || []).filter((k) => k !== key);
  const restoredIds = [
    ...(state.restoredIds || []).filter((t) => t.key !== key),
    { key, restoredAt: nowIso },
  ];
  const candidates = (state.candidates || []).map((c) => {
    const ck = c.stableKey || candidateStableKey(c);
    if (ck !== key) return c;
    return {
      ...c,
      status: 'pending' as const,
      skipReason: undefined,
      skipRuleId: undefined,
      stableKey: ck,
    };
  });

  // Add exception on any rule that skipped this key
  const skipRules = (state.skipRules || []).map((r) => {
    if (!(r.skippedKeys || []).includes(key)) return r;
    return {
      ...r,
      exceptionKeys: [...new Set([...(r.exceptionKeys || []), key])],
      updatedAt: nowIso,
    };
  });

  return {
    ...state,
    skippedIds,
    restoredIds,
    candidates,
    skipRules,
    updatedAt: nowIso,
  };
}

export function applySkipKeys(
  state: ReviewState,
  keys: string[],
  nowIso = new Date().toISOString(),
): ReviewState {
  const skippedIds = [...new Set([...(state.skippedIds || []), ...keys])];
  // Removing from restored tombstones if re-skipped
  const restoredIds = (state.restoredIds || []).filter((t) => !keys.includes(t.key));
  return {
    ...state,
    skippedIds,
    restoredIds,
    updatedAt: nowIso,
  };
}

export function buildIndexedSkipKeys(
  docs: Array<{
    versions: Array<{
      gmailMessageId?: string;
      gmailAttachmentId?: string;
      gmailPartId?: string;
      fileName?: string;
      sizeBytes?: number;
    }>;
  }>,
): Set<string> {
  const keys = new Set<string>();
  for (const d of docs) {
    for (const v of d.versions || []) {
      if (!v.gmailMessageId) continue;
      const like: SkippedCandidateLike = {
        gmailMessageId: v.gmailMessageId,
        gmailAttachmentId: v.gmailAttachmentId,
        gmailPartId: v.gmailPartId,
        fileName: v.fileName,
        sizeBytes: v.sizeBytes,
      };
      keys.add(candidateStableKey(like));
    }
  }
  return keys;
}
