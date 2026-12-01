import {
  applyRulesToPending,
  buildSkipSimilarOptions,
  createSkipRule,
  hasStrongImportantSignals,
  normalizeToPattern,
  ruleMatchesCandidate,
} from '../src/lib/skipRules';
import { applyRestore } from '../src/lib/reviewStateMerge';
import { candidateStableKey } from '../src/lib/attachmentKey';
import { emptyReviewState } from '../src/types/review';
import type { ScanCandidate } from '../src/types/document';

function pending(
  partial: Partial<ScanCandidate> & { id: string },
): ScanCandidate {
  return {
    gmailMessageId: partial.gmailMessageId ?? 'msg1',
    gmailAttachmentId: partial.gmailAttachmentId ?? 'att1',
    gmailPartId: partial.gmailPartId,
    subject: partial.subject ?? 'Subject',
    from: partial.from ?? 'sender@example.com',
    date: partial.date ?? '2026-01-01T00:00:00.000Z',
    fileName: partial.fileName ?? 'doc.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 1000,
    status: partial.status ?? 'pending',
    classification: partial.classification,
    categoryOverride: partial.categoryOverride,
    ...partial,
  };
}

describe('skipRules — ruleMatchesCandidate', () => {
  it('matches fromExact sender', () => {
    expect(
      ruleMatchesCandidate({ fromExact: 'bank@hdfc.com' }, { from: 'HDFC <bank@hdfc.com>' }),
    ).toBe(true);
    expect(
      ruleMatchesCandidate({ fromExact: 'bank@hdfc.com' }, { from: 'other@x.com' }),
    ).toBe(false);
  });

  it('matches fromDomain', () => {
    expect(
      ruleMatchesCandidate({ fromDomain: 'promo.example.com' }, { from: 'Deals <n@promo.example.com>' }),
    ).toBe(true);
    expect(
      ruleMatchesCandidate({ fromDomain: 'promo.example.com' }, { from: 'a@other.com' }),
    ).toBe(false);
  });

  it('matches subjectPattern after normalization', () => {
    const pattern = normalizeToPattern('Your statement for March 2026');
    expect(
      ruleMatchesCandidate(
        { subjectPattern: pattern },
        { subject: 'Fwd: Your statement for April 2026' },
      ),
    ).toBe(true);
    expect(
      ruleMatchesCandidate({ subjectPattern: pattern }, { subject: 'Invoice #99210' }),
    ).toBe(false);
  });

  it('matches filenamePattern', () => {
    const pattern = normalizeToPattern('Invoice for ₹12,345.56.pdf');
    expect(pattern).toContain('*');
    expect(
      ruleMatchesCandidate(
        { filenamePattern: pattern },
        { fileName: 'Invoice for ₹99,100.00.pdf' },
      ),
    ).toBe(true);
  });

  it('matches typeLabel from classification', () => {
    expect(
      ruleMatchesCandidate(
        { typeLabel: 'BankStatement' },
        {
          classification: {
            category: 'Banking',
            title: 'Stmt',
            metadata: { documentType: 'BankStatement' },
            confidence: 0.9,
          },
        },
      ),
    ).toBe(true);
    expect(
      ruleMatchesCandidate(
        { typeLabel: 'Receipt' },
        {
          classification: {
            category: 'Banking',
            title: 'Stmt',
            metadata: { documentType: 'BankStatement' },
            confidence: 0.9,
          },
        },
      ),
    ).toBe(false);
  });

  it('combined sender AND type require both', () => {
    const criteria = { fromExact: 'news@retailer.com', typeLabel: 'Promo/marketing' };
    expect(
      ruleMatchesCandidate(criteria, {
        from: 'news@retailer.com',
        classification: {
          category: 'Other',
          title: 'Sale',
          metadata: { documentType: 'Promo/marketing' },
          confidence: 0.5,
        },
      }),
    ).toBe(true);
    expect(
      ruleMatchesCandidate(criteria, {
        from: 'news@retailer.com',
        classification: {
          category: 'Other',
          title: 'Sale',
          metadata: { documentType: 'Receipt' },
          confidence: 0.5,
        },
      }),
    ).toBe(false);
    expect(
      ruleMatchesCandidate(criteria, {
        from: 'other@x.com',
        classification: {
          category: 'Other',
          title: 'Sale',
          metadata: { documentType: 'Promo/marketing' },
          confidence: 0.5,
        },
      }),
    ).toBe(false);
  });
});

describe('skipRules — normalizeToPattern', () => {
  it('strips Re/Fwd prefixes', () => {
    expect(normalizeToPattern('Re: Re: Fwd: Policy renewal')).toBe('Policy renewal');
  });

  it('replaces dates, amounts, and long ids with *', () => {
    const s = normalizeToPattern(
      'Re: Invoice INV-20261130 for ₹12,345.67 dated 2026-11-30',
    );
    expect(s).toMatch(/\*/);
    expect(s).not.toMatch(/2026-11-30/);
    expect(s).not.toMatch(/12345/);
    expect(normalizeToPattern('Dec 2025 premium notice')).toMatch(/\*/);
  });
});

describe('skipRules — applyRulesToPending phases', () => {
  const senderRule = createSkipRule({ fromExact: 'spam@ads.com' }, '2026-01-01T00:00:00.000Z');
  senderRule.id = 'rule_sender';
  const typeRule = createSkipRule({ typeLabel: 'Receipt' }, '2026-01-01T00:00:00.000Z');
  typeRule.id = 'rule_type';

  const candidates = [
    pending({
      id: 'a',
      from: 'spam@ads.com',
      classification: {
        category: 'Other',
        title: 'Ad',
        metadata: { documentType: 'Promo' },
        confidence: 0.4,
      },
    }),
    pending({
      id: 'b',
      from: 'shop@store.com',
      classification: {
        category: 'Other',
        title: 'Receipt',
        metadata: { documentType: 'Receipt' },
        confidence: 0.8,
      },
    }),
  ];

  it('pre_triage applies sender/domain/subject/file rules only', () => {
    const { candidates: next, skippedNow } = applyRulesToPending(
      candidates,
      [senderRule, typeRule],
      'pre_triage',
    );
    expect(skippedNow).toHaveLength(1);
    expect(next.find((c) => c.id === 'a')?.status).toBe('rejected');
    expect(next.find((c) => c.id === 'b')?.status).toBe('pending');
  });

  it('post_classify applies type rules only', () => {
    const { candidates: next, skippedNow } = applyRulesToPending(
      candidates,
      [senderRule, typeRule],
      'post_classify',
    );
    expect(skippedNow).toHaveLength(1);
    expect(next.find((c) => c.id === 'b')?.status).toBe('rejected');
    expect(next.find((c) => c.id === 'a')?.status).toBe('pending');
  });
});

describe('skipRules — restore exceptions', () => {
  it('applyRestore adds exceptionKeys; rule still skips others', () => {
    const rule = createSkipRule({ fromDomain: 'marketing.io' }, '2026-01-01T00:00:00.000Z');
    rule.id = 'rule_dom';
    const c1 = pending({ id: '1', from: 'a@marketing.io', gmailMessageId: 'm1', gmailPartId: 'p1' });
    const c2 = pending({ id: '2', from: 'b@marketing.io', gmailMessageId: 'm2', gmailPartId: 'p2' });
  const k1 = candidateStableKey(c1);
    const { candidates: skipped, rules } = applyRulesToPending([c1, c2], [rule], 'pre_triage');
    expect(skipped.every((c) => c.status === 'rejected')).toBe(true);

    let state = emptyReviewState();
    state.skipRules = rules;
    state = applyRestore(state, k1, '2026-06-01T00:00:00.000Z');
    const live = state.skipRules!.find((r) => r.id === 'rule_dom')!;
    expect(live.exceptionKeys).toContain(k1);

    const k2 = candidateStableKey(c2);
    const { candidates: again } = applyRulesToPending(
      [
        pending({ id: '1', from: 'a@marketing.io', gmailMessageId: 'm1', gmailPartId: 'p1', status: 'pending' }),
        pending({ id: '2', from: 'b@marketing.io', gmailMessageId: 'm2', gmailPartId: 'p2', status: 'pending' }),
      ],
      state.skipRules!,
      'pre_triage',
    );
    expect(again.find((c) => candidateStableKey(c) === k1)?.status).toBe('pending');
    expect(again.find((c) => candidateStableKey(c) === k2)?.status).toBe('rejected');
  });
});

describe('skipRules — safety net', () => {
  it('hasStrongImportantSignals for Identity/Tax/Insurance high confidence or registrationNumber', () => {
    expect(
      hasStrongImportantSignals({
        classification: {
          category: 'Identity',
          confidence: 0.75,
          metadata: {},
        },
      }),
    ).toBe(true);
    expect(
      hasStrongImportantSignals({
        classification: {
          category: 'Tax',
          confidence: 0.8,
          metadata: {},
        },
      }),
    ).toBe(true);
    expect(
      hasStrongImportantSignals({
        classification: {
          category: 'Insurance/Vehicle',
          confidence: 0.5,
          metadata: { registrationNumber: 'KA-05-AB-1234' },
        },
      }),
    ).toBe(true);
    expect(
      hasStrongImportantSignals({
        classification: {
          category: 'Other',
          confidence: 0.9,
          metadata: {},
        },
      }),
    ).toBe(false);
  });

  it('applyRulesToPending still skips but lists possiblyImportant', () => {
    const rule = createSkipRule({ fromExact: 'insurer@motor.in' }, '2026-01-01T00:00:00.000Z');
    rule.id = 'rule_ins';
    const c = pending({
      id: 'v',
      from: 'insurer@motor.in',
      gmailMessageId: 'mv',
      gmailPartId: '0.1',
      classification: {
        category: 'Insurance/Vehicle',
        title: 'OD',
        metadata: { registrationNumber: 'KA-01-XY-9999' },
        confidence: 0.95,
      },
    });
    const { candidates, possiblyImportant } = applyRulesToPending([c], [rule], 'pre_triage');
    expect(candidates[0].status).toBe('rejected');
    expect(possiblyImportant).toContain(candidateStableKey(c));
  });
});

describe('skipRules — buildSkipSimilarOptions', () => {
  it('counts pending matches per option', () => {
    const opts = buildSkipSimilarOptions(
      { from: 'x@domain.com', subject: 'Monthly digest', fileName: 'report_jan.pdf' },
      [
        { from: 'x@domain.com', subject: 'Monthly digest', status: 'pending' },
        { from: 'y@other.com', subject: 'Hello', status: 'pending' },
        { from: 'x@domain.com', subject: 'Monthly digest', status: 'approved' },
      ],
    );
    const exact = opts.find((o) => o.id === 'fromExact');
    expect(exact?.matchCount).toBe(1);
  });
});