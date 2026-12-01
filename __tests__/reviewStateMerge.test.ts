import {
  applyRestore,
  applySkipKeys,
  mergeReviewStates,
  normalizeReviewState,
} from '../src/lib/reviewStateMerge';
import { candidateStableKey, migrateSkippedKeys, stableAttachmentKey } from '../src/lib/attachmentKey';
import { createSkipRule } from '../src/lib/skipRules';
import { emptyReviewState } from '../src/types/review';
import type { ScanCandidate } from '../src/types/document';

function cand(
  msg: string,
  partId: string,
  attId: string,
  status: ScanCandidate['status'] = 'pending',
): ScanCandidate {
  return {
    id: `id_${partId}`,
    gmailMessageId: msg,
    gmailAttachmentId: attId,
    gmailPartId: partId,
    subject: 's',
    from: 'f@x.com',
    date: '2026-01-01T00:00:00.000Z',
    fileName: 'doc.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 100,
    status,
  };
}

describe('reviewStateMerge — multi-device merge', () => {
  it('unions skippedIds across devices', () => {
    const kA = stableAttachmentKey({ messageId: 'mA', partId: '0.1' });
    const kB = stableAttachmentKey({ messageId: 'mB', partId: '0.1' });
    const merged = mergeReviewStates([
      { state: { ...emptyReviewState(), skippedIds: [kA] } },
      { state: { ...emptyReviewState(), skippedIds: [kB] } },
    ]);
    expect(merged.skippedIds.sort()).toEqual([kA, kB].sort());
  });

  it('tombstones prevent resurrection of restored keys on merge', () => {
    const key = stableAttachmentKey({ messageId: 'm1', partId: '0.2' });
    const deviceA = {
      ...emptyReviewState(),
      skippedIds: [key],
      restoredIds: [{ key, restoredAt: '2026-05-01T00:00:00.000Z' }],
    };
    const deviceB = {
      ...emptyReviewState(),
      skippedIds: [key],
    };
    const merged = mergeReviewStates([
      { state: deviceA },
      { state: deviceB, modifiedTime: '2026-06-01T00:00:00.000Z' },
    ]);
    expect(merged.skippedIds).not.toContain(key);
    expect(merged.restoredIds?.some((t) => t.key === key)).toBe(true);
  });

  it('skipRules merge by id with sticky removedAt and union exceptionKeys', () => {
    const ruleId = 'rule_shared';
    const key1 = stableAttachmentKey({ messageId: 'x', partId: '1' });
    const key2 = stableAttachmentKey({ messageId: 'y', partId: '1' });
    const base = createSkipRule({ fromDomain: 'ads.io' }, '2026-01-01T00:00:00.000Z');
    base.id = ruleId;

    const phone = {
      ...emptyReviewState(),
      skipRules: [
        {
          ...base,
          updatedAt: '2026-03-01T00:00:00.000Z',
          exceptionKeys: [key1],
          skippedKeys: [key1, key2],
        },
      ],
    };
    const tablet = {
      ...emptyReviewState(),
      skipRules: [
        {
          ...base,
          updatedAt: '2026-04-01T00:00:00.000Z',
          removedAt: '2026-04-02T00:00:00.000Z',
          exceptionKeys: [],
          skippedKeys: [key2],
        },
      ],
    };
    const merged = mergeReviewStates([{ state: phone }, { state: tablet }]);
    const rule = merged.skipRules!.find((r) => r.id === ruleId)!;
    expect(rule.removedAt).toBe('2026-04-02T00:00:00.000Z');
    expect(rule.exceptionKeys).toContain(key1);
    expect(rule.skippedKeys.sort()).toEqual([key1, key2].sort());
  });

  it('candidates merge by stableKey with approved winning over rejected', () => {
    const c = cand('m', '0.1', 'a1');
    const key = candidateStableKey(c);
    const merged = mergeReviewStates([
      {
        state: {
          ...emptyReviewState(),
          candidates: [{ ...c, stableKey: key, status: 'rejected' }],
        },
      },
      {
        state: {
          ...emptyReviewState(),
          candidates: [{ ...c, stableKey: key, status: 'approved' }],
        },
      },
    ]);
    expect(merged.candidates).toHaveLength(1);
    expect(merged.candidates[0].status).toBe('approved');
  });
});

describe('reviewStateMerge — applyRestore / applySkipKeys', () => {
  it('applyRestore removes key from skippedIds and adds tombstone', () => {
    const key = stableAttachmentKey({ messageId: 'mr', partId: '0.1' });
    let state = emptyReviewState();
    state = applySkipKeys(state, [key]);
    expect(state.skippedIds).toContain(key);
    state = applyRestore(state, key, '2026-07-01T00:00:00.000Z');
    expect(state.skippedIds).not.toContain(key);
    expect(state.restoredIds?.some((t) => t.key === key)).toBe(true);
  });
});

describe('reviewStateMerge — legacy key migration at scale', () => {
  it('migrates 100+ legacy messageId::attachmentId keys via candidates to stable keys', () => {
    const candidates: ScanCandidate[] = [];
    const legacySkipped: string[] = [];
    for (let i = 0; i < 120; i++) {
      const msg = `legacy_msg_${i}`;
      const att = `unstable_att_${i}`;
      const partId = `0.${i % 5}`;
      candidates.push(cand(msg, partId, att));
      legacySkipped.push(`${msg}::${att}`);
    }

    const { skippedIds, migratedCount } = migrateSkippedKeys({
      skippedIds: legacySkipped,
      candidates: candidates.map((c) => ({
        gmailMessageId: c.gmailMessageId,
        gmailAttachmentId: c.gmailAttachmentId,
        gmailPartId: c.gmailPartId,
        fileName: c.fileName,
        sizeBytes: c.sizeBytes,
      })),
    });

    expect(migratedCount).toBe(120);
    expect(skippedIds).toHaveLength(120);
    for (const c of candidates) {
      expect(skippedIds).toContain(candidateStableKey(c));
    }
    for (const leg of legacySkipped) {
      expect(skippedIds).not.toContain(leg);
    }
  });

  it('normalizeReviewState migrates skippedIds on load', () => {
    const c = cand('load_msg', '0.9', 'old_att_id');
    const raw = {
      ...emptyReviewState(),
      skippedIds: [`load_msg::old_att_id`],
      candidates: [c],
    };
    const norm = normalizeReviewState(raw);
    expect(norm.skippedIds).toEqual([candidateStableKey(c)]);
    expect(norm.candidates[0].stableKey).toBe(candidateStableKey(c));
  });
});