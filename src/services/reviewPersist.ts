import { Platform } from 'react-native';
import {
  emptyReviewState,
  ReviewState,
  REVIEW_STATE_FILENAME,
} from '../types/review';
import { mergeReviewStates, normalizeReviewState } from '../lib/reviewStateMerge';
import { getDriveService } from './drive';

const LOCAL_KEY = 'kadalas_review_state_v1';
const PREFERRED_REVIEW_ID_KEY = 'kadalas_review_state_file_id_v1';
let memoryFallback: ReviewState | null = null;

export { REVIEW_STATE_FILENAME };

async function localGet(): Promise<ReviewState | null> {
  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      if (!raw) return memoryFallback;
      return normalizeReviewState(JSON.parse(raw) as ReviewState);
    } catch {
      return memoryFallback;
    }
  }
  return memoryFallback ? normalizeReviewState(memoryFallback) : null;
}

async function localSet(state: ReviewState | null): Promise<void> {
  memoryFallback = state;
  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    try {
      if (!state) localStorage.removeItem(LOCAL_KEY);
      else localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
    } catch {
      // QuotaExceeded / private mode — memory only
    }
  }
}

function preferredReviewFileId(): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(PREFERRED_REVIEW_ID_KEY);
    }
  } catch {
    /* ignore */
  }
  return null;
}

function setPreferredReviewFileId(id: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PREFERRED_REVIEW_ID_KEY, id);
    }
  } catch {
    /* ignore */
  }
}

/** Persist review queue + skipped ids + rules. Overwrite Drive file; never delete. */
export async function saveReviewState(state: ReviewState): Promise<ReviewState> {
  const next = normalizeReviewState({
    ...state,
    version: 1,
    updatedAt: new Date().toISOString(),
    lastSyncedAt: new Date().toISOString(),
  });
  await localSet(next);
  try {
    const drive = getDriveService();
    if (typeof (drive as { saveReviewStateMerged?: unknown }).saveReviewStateMerged === 'function') {
      await (drive as { saveReviewStateMerged: (s: ReviewState, preferred?: string | null) => Promise<string> }).saveReviewStateMerged(
        next,
        preferredReviewFileId(),
      ).then((id) => setPreferredReviewFileId(id));
    } else {
      await drive.saveReviewState(next);
    }
  } catch {
    // local / memory cache remains
  }
  return next;
}

/**
 * Load review state: union-merge local + every Drive review-state.json copy.
 * Never picks one by updatedAt alone (that wiped skips across devices).
 */
export async function loadReviewState(): Promise<ReviewState> {
  const local = await localGet();
  try {
    const drive = getDriveService();
    let remotes: Array<{ state: ReviewState; modifiedTime?: string; id?: string }> = [];
    if (typeof (drive as { loadAllReviewStates?: unknown }).loadAllReviewStates === 'function') {
      remotes = await (
        drive as {
          loadAllReviewStates: () => Promise<Array<{ state: ReviewState; modifiedTime: string; id: string }>>;
        }
      ).loadAllReviewStates();
    } else {
      const remote = await drive.loadReviewState();
      if (remote) remotes = [{ state: remote }];
    }

    if (remotes.length && remotes[0]?.id) {
      setPreferredReviewFileId(remotes[0].id);
    }

    const parts = [
      ...(local ? [{ state: local, source: 'local' }] : []),
      ...remotes.map((r) => ({
        state: r.state,
        modifiedTime: r.modifiedTime,
        source: r.id || 'remote',
      })),
    ];

    if (!parts.length) return emptyReviewState();

    const merged = mergeReviewStates(parts);
    await localSet(merged);
    return merged;
  } catch {
    return local ?? emptyReviewState();
  }
}

/** Overwrite review-state.json with an empty document — never trash the file. */
export async function clearReviewState(): Promise<void> {
  const empty = emptyReviewState();
  await localSet(empty);
  try {
    await getDriveService().saveReviewState(empty);
  } catch {
    // ignore
  }
}
