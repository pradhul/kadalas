import { ScanCandidate } from './document';
import { SkipRule } from '../lib/skipRules';
import { candidateStableKey, isAttachmentSkipped } from '../lib/attachmentKey';

/** Drive file under the Kadalas vault root — overwrite only, never delete. */
export const REVIEW_STATE_FILENAME = 'review-state.json';

export type RestoredTombstone = {
  key: string;
  restoredAt: string;
};

export type ReviewState = {
  version: 1;
  updatedAt: string;
  /** Full review queue (pending / approved / rejected / duplicate). */
  candidates: ScanCandidate[];
  /**
   * Stable attachment keys that must never reappear in future scans.
   * Prefer messageId::part:<partId> or messageId::file:<name>::<size>.
   * Legacy messageId::attachmentId keys are migrated on load.
   */
  skippedIds: string[];
  /**
   * Tombstones for restored skips — merge unions must not resurrect these keys.
   */
  restoredIds?: RestoredTombstone[];
  /** Skip-similar rules (synced with review state). */
  skipRules?: SkipRule[];
  /** Last successful write to Drive (ISO). */
  lastSyncedAt: string | null;
};

export function emptyReviewState(nowIso = new Date().toISOString()): ReviewState {
  return {
    version: 1,
    updatedAt: nowIso,
    candidates: [],
    skippedIds: [],
    restoredIds: [],
    skipRules: [],
    lastSyncedAt: null,
  };
}

/** @deprecated Use candidateStableKey — kept for older call sites during migration. */
export function attachmentSkipKey(c: {
  gmailMessageId: string;
  gmailAttachmentId: string;
  gmailPartId?: string;
  fileName?: string;
  sizeBytes?: number;
  stableKey?: string;
}): string {
  return candidateStableKey(c);
}

/** Merge engine/scan candidates with persisted review decisions. */
export function mergeReviewCandidates(
  incoming: ScanCandidate[],
  review: ReviewState,
): ScanCandidate[] {
  const skipped = new Set(review.skippedIds);
  const restored = new Set((review.restoredIds || []).map((t) => t.key));
  const priorByKey = new Map(
    review.candidates.map((c) => {
      const key = c.stableKey || candidateStableKey(c);
      return [key, { ...c, stableKey: key }] as const;
    }),
  );
  const seen = new Set<string>();
  const out: ScanCandidate[] = [];

  for (const c of incoming) {
    const key = c.stableKey || candidateStableKey(c);
    if (seen.has(key)) continue;
    seen.add(key);
    const prior = priorByKey.get(key);
    const matchedSkip =
      isAttachmentSkipped(
        {
          messageId: c.gmailMessageId,
          partId: c.gmailPartId,
          attachmentId: c.gmailAttachmentId,
          filename: c.fileName,
          size: c.sizeBytes,
        },
        skipped,
      ) || skipped.has(key);
    const isSkipped = (matchedSkip || prior?.status === 'rejected') && !restored.has(key);
    if (isSkipped) {
      out.push({ ...c, ...(prior || {}), status: 'rejected', stableKey: key });
      continue;
    }
    if (prior?.status === 'approved') {
      out.push({ ...c, ...prior, status: 'approved', stableKey: key });
      continue;
    }
    out.push({ ...c, stableKey: key });
  }

  // Keep prior rejected/approved that are no longer in the incoming scan list
  for (const c of review.candidates) {
    const key = c.stableKey || candidateStableKey(c);
    if (seen.has(key)) continue;
    if (c.status === 'rejected' || c.status === 'approved') {
      seen.add(key);
      out.push({ ...c, stableKey: key });
    }
  }

  return out;
}

export function reviewCounts(candidates: ScanCandidate[]): {
  toReview: number;
  approved: number;
  skipped: number;
} {
  let toReview = 0;
  let approved = 0;
  let skipped = 0;
  for (const c of candidates) {
    if (c.status === 'pending' || c.status === 'needs_subject_confirm') toReview += 1;
    else if (c.status === 'approved') approved += 1;
    else if (c.status === 'rejected') skipped += 1;
  }
  return { toReview, approved, skipped };
}
