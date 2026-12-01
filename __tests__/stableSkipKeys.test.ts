import {
  candidateStableKey,
  isAttachmentSkipped,
  messageSkipKey,
  stableAttachmentKey,
} from '../src/lib/attachmentKey';
import { applyRulesToPending, createSkipRule } from '../src/lib/skipRules';
import type { ScanCandidate } from '../src/types/document';

describe('stableSkipKeys — partId beats attachmentId', () => {
  it('same attachment with different attachmentId but same partId → same key', () => {
    const base = {
      messageId: 'msg_swathi',
      partId: '0.3',
      filename: 'health_report.pdf',
      size: 88_000,
    };
    const k1 = stableAttachmentKey({ ...base, attachmentId: 'ANGjdJ_first' });
    const k2 = stableAttachmentKey({ ...base, attachmentId: 'ANGjdJ_rescan' });
    expect(k1).toBe(k2);
    expect(k1).toBe('msg_swathi::part:0.3');
  });
});

describe('stableSkipKeys — message-level skip', () => {
  it('isAttachmentSkipped returns true for any part when message skip key is set', () => {
    const mid = 'msg_all_skip';
    const skipped = new Set([messageSkipKey(mid)]);
    expect(
      isAttachmentSkipped(
        { messageId: mid, partId: '0.1', attachmentId: 'x', filename: 'a.pdf', size: 1 },
        skipped,
      ),
    ).toBe(true);
    expect(
      isAttachmentSkipped(
        { messageId: mid, partId: '0.2', attachmentId: 'y', filename: 'b.pdf', size: 2 },
        skipped,
      ),
    ).toBe(true);
    expect(
      isAttachmentSkipped(
        { messageId: 'other', partId: '0.1', attachmentId: 'z', filename: 'c.pdf', size: 1 },
        skipped,
      ),
    ).toBe(false);
  });
});

describe('stableSkipKeys — rules on rescan with new attachmentIds', () => {
  function healthPdf(partId: string, attachmentId: string): ScanCandidate {
    return {
      id: `c_${partId}`,
      gmailMessageId: 'msg_health_20261130',
      gmailAttachmentId: attachmentId,
      gmailPartId: partId,
      subject: 'Health report Nov 2026',
      from: 'Swathi <reports@thyrocare.com>',
      date: '2026-11-30T00:00:00.000Z',
      fileName: `report_${partId}.pdf`,
      mimeType: 'application/pdf',
      sizeBytes: 50_000,
      status: 'pending',
    };
  }

  it('skip rule stable keys still match after Gmail returns new attachmentIds', () => {
    const rule = createSkipRule({ fromDomain: 'thyrocare.com' }, '2026-01-01T00:00:00.000Z');
    rule.id = 'rule_health_domain';

    const firstScan = [
      healthPdf('0.1', 'ATT_v1_a'),
      healthPdf('0.2', 'ATT_v1_b'),
      healthPdf('0.3', 'ATT_v1_c'),
    ];
    const first = applyRulesToPending(firstScan, [rule], 'pre_triage');
    const keysFirst = first.skippedNow;
    expect(keysFirst).toHaveLength(3);

    const rescan = [
      healthPdf('0.1', 'ATT_v2_a'),
      healthPdf('0.2', 'ATT_v2_b'),
      healthPdf('0.3', 'ATT_v2_c'),
    ];
    const second = applyRulesToPending(rescan, first.rules, 'pre_triage');
    expect(second.skippedNow.sort()).toEqual(keysFirst.sort());

    for (const c of rescan) {
      expect(isAttachmentSkipped(
        {
          messageId: c.gmailMessageId,
          partId: c.gmailPartId,
          attachmentId: c.gmailAttachmentId,
          filename: c.fileName,
          size: c.sizeBytes,
        },
        new Set(keysFirst),
      )).toBe(true);
    }
  });

  it('candidateStableKey is stable across attachmentId churn when partId is set', () => {
    const c: ScanCandidate = {
      id: 'x',
      gmailMessageId: 'm',
      gmailAttachmentId: 'old_att',
      gmailPartId: '1.2',
      subject: 's',
      from: 'f',
      date: '2026-01-01T00:00:00.000Z',
      fileName: 'f.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 10,
      status: 'pending',
    };
    const key1 = candidateStableKey(c);
    const key2 = candidateStableKey({ ...c, gmailAttachmentId: 'new_att' });
    expect(key1).toBe(key2);
  });
});