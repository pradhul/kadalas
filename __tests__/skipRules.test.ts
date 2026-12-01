import {
  applyRulesToPending,
  buildSkipSimilarOptions,
  createSkipRule,
  hasStrongImportantSignals,
  normalizeToPattern,
  ruleMatchesCandidate,
} from '../src/lib/skipRules';
import { applyRestore, mergeReviewStates } from '../src/lib/reviewStateMerge';
import { emptyReviewState } from '../src/types/review';
import { ScanCandidate } from '../src/types/document';

function makeCand(partial: Partial<ScanCandidate> & { id: string }): ScanCandidate {
  return {
    gmailMessageId: partial.gmailMessageId || `msg_${partial.id}`,
    gmailAttachmentId: partial.gmailAttachmentId || `att_${partial.id}`,
    gmailPartId: partial.gmailPartId || '0',
    subject: partial.subject || 'Hello',
    from: partial.from || 'Sender <a@example.com>',
    date: partial.date || '2026-11-30T04:00:00.000Z',
    fileName: partial.fileName || `${partial.id}.pdf`,
    mimeType: 'application/pdf',
    sizeBytes: partial.sizeBytes ?? 1000,
    status: partial.status || 'pending',
    classification: partial.classification || {
      category: 'Other',
      title: partial.id,
      metadata: { documentType: 'Other' },
      confidence: 0.5,
      isImportantDocument: true,
    },
    ...partial,
  };
}

describe('normalizeToPattern', () => {
  it('strips Re/Fwd, dates, amounts and IDs', () => {
    expect(normalizeToPattern('Re: Your statement for Nov 2026 is ready')).toMatch(/statement/i);
    expect(normalizeToPattern('Re: Your statement for Nov 2026 is ready')).toContain('*');
    expect(normalizeToPattern('Invoice ₹12,345 for order 998877')).toMatch(/\*/);
    expect(normalizeToPattern('Fwd: Fwd: Hello')).toBe('Hello');
  });

  it('normalizes filenames', () => {
    const p = normalizeToPattern('Footer123.jpg');
    expect(p.toLowerCase()).toContain('footer');
    expect(p).toContain('*');
  });
});

describe('ruleMatchesCandidate', () => {
  const c = makeCand({
    id: '1',
    from: 'Bank <alerts@hdfc.com>',
    subject: 'Your statement for Nov 2026 is ready',
    fileName: 'statement_9988.pdf',
    classification: {
      category: 'Banking',
      title: 'Statement',
      metadata: { documentType: 'Statement' },
      confidence: 0.9,
      isImportantDocument: true,
    },
  });

  it('matches sender exact', () => {
    expect(ruleMatchesCandidate({ fromExact: 'alerts@hdfc.com' }, c)).toBe(true);
    expect(ruleMatchesCandidate({ fromExact: 'other@hdfc.com' }, c)).toBe(false);
  });

  it('matches domain', () => {
    expect(ruleMatchesCandidate({ fromDomain: 'hdfc.com' }, c)).toBe(true);
    expect(ruleMatchesCandidate({ fromDomain: 'icici.com' }, c)).toBe(false);
  });

  it('matches subject pattern', () => {
    const pat = normalizeToPattern(c.subject);
    expect(ruleMatchesCandidate({ subjectPattern: pat }, c)).toBe(true);
  });

  it('matches filename pattern', () => {
    const pat = normalizeToPattern(c.fileName);
    expect(ruleMatchesCandidate({ filenamePattern: pat }, c)).toBe(true);
  });

  it('matches type', () => {
    expect(ruleMatchesCandidate({ typeLabel: 'Statement' }, c)).toBe(true);
    expect(ruleMatchesCandidate({ typeLabel: 'Receipt' }, c)).toBe(false);
  });

  it('matches combined sender AND type', () => {
    expect(
      ruleMatchesCandidate({ fromExact: 'alerts@hdfc.com', typeLabel: 'Statement' }, c),
    ).toBe(true);
    expect(
      ruleMatchesCandidate({ fromExact: 'alerts@hdfc.com', typeLabel: 'Receipt' }, c),
    ).toBe(false);
  });
});

describe('buildSkipSimilarOptions', () => {
  it('returns live counts and defaults to most specific', () => {
    const seed = makeCand({
      id: 'seed',
      from: 'Promo <news@brand.com>',
      subject: 'Sale ends 2026-12-01',
      fileName: 'banner_99.jpg',
      classification: {
        category: 'Other',
        title: 'Promo',
        metadata: { documentType: 'Promo/marketing' },
        confidence: 0.8,
        isImportantDocument: false,
      },
    });
    const pending = [
      seed,
      makeCand({
        id: '2',
        from: 'Promo <news@brand.com>',
        subject: 'Sale ends 2026-11-01',
        fileName: 'banner_11.jpg',
        classification: seed.classification,
      }),
      makeCand({
        id: '3',
        from: 'Other <x@else.com>',
        subject: 'Hello',
        fileName: 'x.pdf',
      }),
    ];
    const opts = buildSkipSimilarOptions(seed, pending);
    expect(opts[0].id).toBe('fromExact');
    expect(opts.find((o) => o.id === 'fromExact')?.matchCount).toBe(2);
  });
});

describe('applyRulesToPending', () => {
  it('applies pre_triage sender rules without needing classification type', () => {
    const rule = createSkipRule({ fromExact: 'news@brand.com' });
    const cands = [
      makeCand({ id: 'a', from: 'Brand <news@brand.com>' }),
      makeCand({ id: 'b', from: 'Other <x@else.com>' }),
    ];
    const out = applyRulesToPending(cands, [rule], 'pre_triage');
    expect(out.skippedNow).toHaveLength(1);
    expect(out.candidates.find((c) => c.id === 'a')?.status).toBe('rejected');
    expect(out.candidates.find((c) => c.id === 'a')?.skipReason).toMatch(/Skipped by rule/);
    expect(out.candidates.find((c) => c.id === 'b')?.status).toBe('pending');
  });

  it('applies type rules only in post_classify', () => {
    const rule = createSkipRule({ typeLabel: 'Receipt' });
    const cands = [
      makeCand({
        id: 'r',
        classification: {
          category: 'Banking',
          title: 'Receipt',
          metadata: { documentType: 'Receipt' },
          confidence: 0.9,
          isImportantDocument: true,
        },
      }),
    ];
    const pre = applyRulesToPending(cands, [rule], 'pre_triage');
    expect(pre.skippedNow).toHaveLength(0);
    const post = applyRulesToPending(cands, [rule], 'post_classify');
    expect(post.skippedNow).toHaveLength(1);
  });

  it('flags possibly important items but still skips them', () => {
    const rule = createSkipRule({ fromDomain: 'gov.in' });
    const cands = [
      makeCand({
        id: 'tax',
        from: 'ITD <noreply@gov.in>',
        classification: {
          category: 'Tax',
          title: 'ITR',
          metadata: { documentType: 'Return', referenceNumber: 'ACK123' },
          confidence: 0.95,
          isImportantDocument: true,
        },
      }),
    ];
    expect(hasStrongImportantSignals(cands[0])).toBe(true);
    const out = applyRulesToPending(cands, [rule], 'pre_triage');
    expect(out.skippedNow).toHaveLength(1);
    expect(out.possiblyImportant).toHaveLength(1);
    expect(out.rules[0].possiblyImportantKeys).toContain(out.possiblyImportant[0]);
  });

  it('honours exceptions after restore', () => {
    const rule = createSkipRule({ fromExact: 'news@brand.com' });
    const cands = [
      makeCand({ id: 'a', from: 'Brand <news@brand.com>', gmailPartId: '1' }),
      makeCand({ id: 'b', from: 'Brand <news@brand.com>', gmailPartId: '2' }),
    ];
    let applied = applyRulesToPending(cands, [rule], 'pre_triage');
    expect(applied.skippedNow).toHaveLength(2);

    let state = emptyReviewState();
    state.candidates = applied.candidates;
    state.skippedIds = applied.skippedNow;
    state.skipRules = applied.rules;
    const key = applied.skippedNow[0];
    state = applyRestore(state, key);
    expect(state.skipRules![0].exceptionKeys).toContain(key);

    const again = applyRulesToPending(state.candidates, state.skipRules!, 'pre_triage');
    // Exception prevents re-skip of restored; other still skipped (already rejected)
    const restored = again.candidates.find((c) => (c.stableKey || '').includes('part:1') || c.id === 'a');
    expect(restored?.status).toBe('pending');
  });
});

describe('mergeReviewStates skip rules', () => {
  it('unions rules and keeps sticky removedAt', () => {
    const rule = createSkipRule({ fromDomain: 'spam.com' });
    const phone = emptyReviewState('2026-01-01T00:00:00.000Z');
    phone.skipRules = [{ ...rule, skippedCount: 2, skippedKeys: ['a'] }];
    phone.skippedIds = ['a'];
    const pc = emptyReviewState('2026-01-02T00:00:00.000Z');
    pc.skipRules = [
      {
        ...rule,
        updatedAt: '2026-01-02T00:00:00.000Z',
        removedAt: '2026-01-02T00:00:00.000Z',
        skippedCount: 3,
        skippedKeys: ['a', 'b'],
      },
    ];
    pc.skippedIds = ['b'];
    const merged = mergeReviewStates([{ state: phone }, { state: pc }]);
    expect(merged.skippedIds.sort()).toEqual(['a', 'b']);
    expect(merged.skipRules![0].removedAt).toBeTruthy();
    expect(merged.skipRules![0].skippedKeys.sort()).toEqual(['a', 'b']);
  });
});
