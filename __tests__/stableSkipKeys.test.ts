import {
  isAttachmentSkipped,
  messageSkipKey,
  migrateSkippedKeys,
  stableAttachmentKey,
} from '../src/lib/attachmentKey';
import { createSkipRule, applyRulesToPending } from '../src/lib/skipRules';
import { ScanCandidate } from '../src/types/document';

describe('stable attachment keys', () => {
  it('same partId with different attachmentId → same key', () => {
    const a = stableAttachmentKey({
      messageId: 'msg1',
      partId: '1.2',
      attachmentId: 'AAAA',
      filename: 'a.pdf',
      size: 10,
    });
    const b = stableAttachmentKey({
      messageId: 'msg1',
      partId: '1.2',
      attachmentId: 'BBBB',
      filename: 'a.pdf',
      size: 10,
    });
    expect(a).toBe(b);
    expect(a).toBe('msg1::part:1.2');
  });

  it('falls back to filename::size', () => {
    expect(
      stableAttachmentKey({
        messageId: 'm',
        attachmentId: 'x',
        filename: 'Report.PDF',
        size: 42,
      }),
    ).toBe('m::file:report.pdf::42');
  });

  it('isAttachmentSkipped honours message-level skips', () => {
    const set = new Set([messageSkipKey('msg9')]);
    expect(
      isAttachmentSkipped({ messageId: 'msg9', filename: 'a.pdf', size: 1 }, set),
    ).toBe(true);
    expect(
      isAttachmentSkipped({ messageId: 'other', filename: 'a.pdf', size: 1 }, set),
    ).toBe(false);
  });

  it('migrates 100+ legacy keys via candidates', () => {
    const candidates = Array.from({ length: 120 }, (_, i) => ({
      gmailMessageId: `msg${i}`,
      gmailAttachmentId: `oldAtt${i}`,
      gmailPartId: `${i}`,
      fileName: `f${i}.pdf`,
      sizeBytes: i,
    }));
    const skippedIds = candidates.map((c) => `${c.gmailMessageId}::${c.gmailAttachmentId}`);
    const out = migrateSkippedKeys({ skippedIds, candidates });
    expect(out.migratedCount).toBe(120);
    expect(out.skippedIds).toHaveLength(120);
    expect(out.skippedIds.every((k) => k.includes('::part:'))).toBe(true);
  });

  it('rules still match on rescan with new attachmentIds', () => {
    const rule = createSkipRule({ fromExact: 'docs@clinic.com' });
    const first: ScanCandidate = {
      id: 'c1',
      gmailMessageId: 'swathi',
      gmailAttachmentId: 'ATT_OLD',
      gmailPartId: '0',
      subject: 'Swathi Health Reports',
      from: 'Clinic <docs@clinic.com>',
      date: '2026-11-30T04:00:00.000Z',
      fileName: 'report1.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      status: 'pending',
    };
    const rescan: ScanCandidate = {
      ...first,
      id: 'c1b',
      gmailAttachmentId: 'ATT_NEW_UNSTABLE',
    };
    const applied = applyRulesToPending([first], [rule], 'pre_triage');
    expect(applied.skippedNow).toHaveLength(1);
    const again = applyRulesToPending([rescan], applied.rules, 'pre_triage');
    expect(again.skippedNow).toHaveLength(1);
    expect(again.skippedNow[0]).toBe(applied.skippedNow[0]);
  });
});
