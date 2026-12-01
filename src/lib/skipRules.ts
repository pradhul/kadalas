/**
 * "Skip similar" rules — sender / domain / subject pattern / filename pattern / type.
 * Sender/domain/subject/filename rules apply before AI triage; type rules after classify.
 */

import { extractEmailAddress } from './gmailAddress';
import { candidateStableKey, SkippedCandidateLike } from './attachmentKey';
import { VaultCategory } from '../types/document';

export type SkipRuleCriteria = {
  fromExact?: string;
  fromDomain?: string;
  subjectPattern?: string;
  filenamePattern?: string;
  /** Category or document kind label (e.g. Promo/marketing, Receipt, Health/Medical) */
  typeLabel?: string;
};

export type SkipRule = {
  id: string;
  createdAt: string;
  updatedAt: string;
  paused?: boolean;
  removedAt?: string | null;
  criteria: SkipRuleCriteria;
  description: string;
  skippedCount: number;
  /** Items this rule skipped (stable keys) — for bulk restore when removing. */
  skippedKeys: string[];
  /** Restored exceptions — rule still active but these keys are exempt. */
  exceptionKeys: string[];
  /** Keys flagged as possibly important when safety-net fired. */
  possiblyImportantKeys?: string[];
};

export type SkipSimilarOptionId =
  | 'fromExact'
  | 'fromDomain'
  | 'subjectPattern'
  | 'filenamePattern'
  | 'typeLabel';

export type SkipSimilarOption = {
  id: SkipSimilarOptionId;
  label: string;
  value: string;
  matchCount: number;
};

/** Strip Re/Fwd, digits, dates, amounts, long IDs → template with *. */
export function normalizeToPattern(raw?: string | null): string {
  let s = (raw || '').trim();
  if (!s) return '';
  s = s.replace(/^(?:re|fw|fwd)\s*:\s*/gi, '');
  while (/^(?:re|fw|fwd)\s*:\s*/i.test(s)) {
    s = s.replace(/^(?:re|fw|fwd)\s*:\s*/i, '');
  }
  // ISO / slash dates
  s = s.replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, '*');
  s = s.replace(/\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/g, '*');
  // Month names + year
  s = s.replace(
    /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}\b/gi,
    '*',
  );
  // Currency amounts
  s = s.replace(/(?:₹|rs\.?|inr|usd|\$|€|£)\s*[\d,.]+/gi, '*');
  s = s.replace(/\b\d{1,3}(?:,\d{2,3})+(?:\.\d+)?\b/g, '*');
  // Long numeric runs → *; keep alphabetic prefixes (Footer123 → Footer*)
  s = s.replace(/\b\d{4,}\b/g, '*');
  s = s.replace(/([a-z]+)\d{3,}[a-z0-9]*/gi, '$1*');
  s = s.replace(/\b\d{3,}[a-z]+[a-z0-9]*/gi, '*');
  // Collapse whitespace and repeated *
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\*+(?:\s*\*)+/g, '*');
  return s;
}

export function patternToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function domainFromAddress(from?: string | null): string | null {
  const email = extractEmailAddress(from);
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  return email.slice(at + 1).toLowerCase();
}

export function typeLabelForCandidate(c: {
  classification?: { category?: string; metadata?: { documentType?: string } };
  categoryOverride?: string;
  skipReason?: string;
}): string {
  if (c.categoryOverride) return c.categoryOverride;
  const docType = c.classification?.metadata?.documentType;
  if (docType) return docType;
  if (c.classification?.category) return c.classification.category;
  return 'Other';
}

export function describeRule(criteria: SkipRuleCriteria): string {
  const parts: string[] = [];
  if (criteria.fromExact) parts.push(`from ${criteria.fromExact}`);
  if (criteria.fromDomain) parts.push(`domain @${criteria.fromDomain}`);
  if (criteria.subjectPattern) parts.push(`subject “${criteria.subjectPattern}”`);
  if (criteria.filenamePattern) parts.push(`file “${criteria.filenamePattern}”`);
  if (criteria.typeLabel) parts.push(`type ${criteria.typeLabel}`);
  return parts.length ? parts.join(' · ') : 'Skip similar';
}

export function buildSkipSimilarOptions(
  seed: {
    from?: string;
    subject?: string;
    fileName?: string;
    classification?: { category?: string; metadata?: { documentType?: string } };
    categoryOverride?: string;
  },
  pending: Array<{
    from?: string;
    subject?: string;
    fileName?: string;
    status?: string;
    classification?: { category?: string; metadata?: { documentType?: string } };
    categoryOverride?: string;
  }>,
): SkipSimilarOption[] {
  const pendingOnly = pending.filter(
    (c) => c.status === 'pending' || c.status === 'needs_subject_confirm' || !c.status,
  );
  const email = extractEmailAddress(seed.from) || '';
  const domain = domainFromAddress(seed.from) || '';
  const subjectPattern = normalizeToPattern(seed.subject);
  const filenamePattern = normalizeToPattern(seed.fileName);
  const typeLabel = typeLabelForCandidate(seed);

  const opts: SkipSimilarOption[] = [];
  if (email) {
    const criteria = { fromExact: email };
    opts.push({
      id: 'fromExact',
      label: 'From this sender',
      value: email,
      matchCount: pendingOnly.filter((c) => ruleMatchesCandidate(criteria, c)).length,
    });
  }
  if (domain) {
    const criteria = { fromDomain: domain };
    opts.push({
      id: 'fromDomain',
      label: 'From this domain',
      value: `@${domain}`,
      matchCount: pendingOnly.filter((c) => ruleMatchesCandidate(criteria, c)).length,
    });
  }
  if (subjectPattern) {
    const criteria = { subjectPattern };
    opts.push({
      id: 'subjectPattern',
      label: 'Same subject pattern',
      value: subjectPattern,
      matchCount: pendingOnly.filter((c) => ruleMatchesCandidate(criteria, c)).length,
    });
  }
  if (filenamePattern) {
    const criteria = { filenamePattern };
    opts.push({
      id: 'filenamePattern',
      label: 'Same attachment name pattern',
      value: filenamePattern,
      matchCount: pendingOnly.filter((c) => ruleMatchesCandidate(criteria, c)).length,
    });
  }
  if (typeLabel) {
    const criteria = { typeLabel };
    opts.push({
      id: 'typeLabel',
      label: 'Same type',
      value: typeLabel,
      matchCount: pendingOnly.filter((c) => ruleMatchesCandidate(criteria, c)).length,
    });
  }
  // Default most specific first: exact sender → filename → subject → type → domain
  const order: SkipSimilarOptionId[] = [
    'fromExact',
    'filenamePattern',
    'subjectPattern',
    'typeLabel',
    'fromDomain',
  ];
  opts.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return opts;
}

export function ruleMatchesCandidate(
  criteria: SkipRuleCriteria,
  c: {
    from?: string;
    subject?: string;
    fileName?: string;
    classification?: { category?: string; metadata?: { documentType?: string } };
    categoryOverride?: string;
  },
): boolean {
  if (criteria.fromExact) {
    const email = extractEmailAddress(c.from) || '';
    if (email.toLowerCase() !== criteria.fromExact.toLowerCase()) return false;
  }
  if (criteria.fromDomain) {
    const domain = domainFromAddress(c.from);
    if (!domain || domain !== criteria.fromDomain.toLowerCase()) return false;
  }
  if (criteria.subjectPattern) {
    const norm = normalizeToPattern(c.subject);
    if (!patternToRegex(criteria.subjectPattern).test(norm)) return false;
  }
  if (criteria.filenamePattern) {
    const norm = normalizeToPattern(c.fileName);
    if (!patternToRegex(criteria.filenamePattern).test(norm)) return false;
  }
  if (criteria.typeLabel) {
    if (typeLabelForCandidate(c).toLowerCase() !== criteria.typeLabel.toLowerCase()) return false;
  }
  return true;
}

/** Pre-triage rules (no typeLabel). */
export function isPreTriageRule(rule: SkipRule): boolean {
  return !rule.criteria.typeLabel || Object.keys(rule.criteria).some((k) => k !== 'typeLabel');
}

export function activeRules(rules: SkipRule[] | undefined | null): SkipRule[] {
  return (rules || []).filter((r) => !r.paused && !r.removedAt);
}

export function createSkipRule(
  criteria: SkipRuleCriteria,
  nowIso = new Date().toISOString(),
): SkipRule {
  return {
    id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: nowIso,
    updatedAt: nowIso,
    paused: false,
    removedAt: null,
    criteria,
    description: describeRule(criteria),
    skippedCount: 0,
    skippedKeys: [],
    exceptionKeys: [],
    possiblyImportantKeys: [],
  };
}

/**
 * Safety net: strong important-document signals.
 * Still skip, but flag for review.
 */
export function hasStrongImportantSignals(c: {
  classification?: {
    category?: string;
    confidence?: number;
    metadata?: { registrationNumber?: string; referenceNumber?: string };
    isImportantDocument?: boolean;
  };
  categoryOverride?: string;
}): boolean {
  const cat = (c.categoryOverride || c.classification?.category || '') as string;
  const meta = c.classification?.metadata || {};
  if (meta.registrationNumber || meta.referenceNumber) return true;
  const importantCats = ['Identity', 'Tax', 'Insurance/Vehicle', 'Insurance/Health', 'Insurance/Home', 'Insurance/Life', 'Health/Medical'];
  if (importantCats.some((x) => cat === x || cat.startsWith('Insurance'))) {
    if ((c.classification?.confidence ?? 0) >= 0.7) return true;
  }
  return false;
}

export function applyRulesToPending<T extends SkippedCandidateLike & {
  from?: string;
  subject?: string;
  fileName?: string;
  status: string;
  classification?: {
    category?: VaultCategory | string;
    confidence?: number;
    metadata?: { registrationNumber?: string; referenceNumber?: string; documentType?: string };
  };
  categoryOverride?: VaultCategory;
  skipReason?: string;
  skipRuleId?: string;
}>(
  candidates: T[],
  rules: SkipRule[],
  phase: 'pre_triage' | 'post_classify',
): {
  candidates: T[];
  rules: SkipRule[];
  skippedNow: string[];
  possiblyImportant: string[];
} {
  const active = activeRules(rules).filter((r) => {
    if (phase === 'pre_triage') return !r.criteria.typeLabel;
    return Boolean(r.criteria.typeLabel);
  });

  if (!active.length) {
    return { candidates, rules, skippedNow: [], possiblyImportant: [] };
  }

  const ruleMap = new Map(rules.map((r) => [r.id, { ...r }]));
  const skippedNow: string[] = [];
  const possiblyImportant: string[] = [];

  const next = candidates.map((c) => {
    if (c.status !== 'pending' && c.status !== 'needs_subject_confirm') return c;
    const key = candidateStableKey(c);
    for (const rule of active) {
      const live = ruleMap.get(rule.id)!;
      if (live.exceptionKeys.includes(key)) continue;
      if (!ruleMatchesCandidate(live.criteria, c)) continue;

      const important = hasStrongImportantSignals(c);
      if (important) {
        possiblyImportant.push(key);
        live.possiblyImportantKeys = [...new Set([...(live.possiblyImportantKeys || []), key])];
      }

      live.skippedKeys = [...new Set([...live.skippedKeys, key])];
      live.skippedCount = live.skippedKeys.length;
      live.updatedAt = new Date().toISOString();
      skippedNow.push(key);
      return {
        ...c,
        status: 'rejected' as const,
        skipReason: `Skipped by rule: ${live.description}`,
        skipRuleId: live.id,
      };
    }
    return c;
  });

  return {
    candidates: next,
    rules: [...ruleMap.values()],
    skippedNow: [...new Set(skippedNow)],
    possiblyImportant: [...new Set(possiblyImportant)],
  };
}
