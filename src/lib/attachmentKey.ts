/**
 * Stable Gmail attachment identity.
 * Gmail's `attachmentId` changes on every messages.get — never use it alone for skips/dedupe.
 * Prefer messageId::part:<partId>, then messageId::file:<filename>::<size>.
 */

export type AttachmentKeyInput = {
  messageId: string;
  /** Gmail MIME partId (stable within a message). */
  partId?: string | null;
  /** Unstable download id — only a last resort. */
  attachmentId?: string | null;
  filename?: string | null;
  size?: number | null;
};

export type SkippedCandidateLike = {
  gmailMessageId: string;
  gmailAttachmentId?: string;
  gmailPartId?: string;
  fileName?: string;
  sizeBytes?: number;
  /** Previously computed stable key if already migrated */
  stableKey?: string;
};

const PART_PREFIX = 'part:';
const FILE_PREFIX = 'file:';
const ATT_PREFIX = 'att:';
const MSG_PREFIX = 'msg:';

export function normalizeFileName(name?: string | null): string {
  return (name || '').replace(/^.*[/\\]/, '').trim().toLowerCase();
}

/** Primary stable key for an attachment. */
export function stableAttachmentKey(input: AttachmentKeyInput): string {
  const mid = (input.messageId || '').trim();
  if (!mid) return `${MSG_PREFIX}unknown`;

  if (input.partId) {
    return `${mid}::${PART_PREFIX}${input.partId}`;
  }

  const name = normalizeFileName(input.filename);
  const size = input.size ?? 0;
  if (name) {
    return `${mid}::${FILE_PREFIX}${name}::${size}`;
  }

  if (input.attachmentId) {
    return `${mid}::${ATT_PREFIX}${input.attachmentId}`;
  }

  return `${mid}::${MSG_PREFIX}all`;
}

/** Message-level skip: any attachment on this message. */
export function messageSkipKey(messageId: string): string {
  return `${messageId}::${MSG_PREFIX}all`;
}

export function isMessageSkipKey(key: string): boolean {
  return key.endsWith(`::${MSG_PREFIX}all`);
}

export function messageIdFromKey(key: string): string | null {
  const i = key.indexOf('::');
  if (i <= 0) return null;
  return key.slice(0, i);
}

/** Legacy format messageId::attachmentId (no known prefix after ::). */
export function isLegacyAttachmentKey(key: string): boolean {
  const parts = key.split('::');
  if (parts.length !== 2) return false;
  const rest = parts[1] || '';
  return !(
    rest.startsWith(PART_PREFIX) ||
    rest.startsWith(FILE_PREFIX) ||
    rest.startsWith(ATT_PREFIX) ||
    rest.startsWith(MSG_PREFIX)
  );
}

export function candidateStableKey(c: SkippedCandidateLike): string {
  if (c.stableKey) return c.stableKey;
  return stableAttachmentKey({
    messageId: c.gmailMessageId,
    partId: c.gmailPartId,
    attachmentId: c.gmailAttachmentId,
    filename: c.fileName,
    size: c.sizeBytes,
  });
}

/**
 * Migrate a bag of skipped keys (+ optional candidate records) to stable keys.
 * Returns new skipped set + message-level skips when only messageId survives.
 */
export function migrateSkippedKeys(input: {
  skippedIds: string[];
  candidates?: SkippedCandidateLike[];
}): { skippedIds: string[]; migratedCount: number; messageLevelCount: number } {
  const byMessage = new Map<string, SkippedCandidateLike[]>();
  for (const c of input.candidates || []) {
    const list = byMessage.get(c.gmailMessageId) || [];
    list.push(c);
    byMessage.set(c.gmailMessageId, list);
  }

  const out = new Set<string>();
  let migratedCount = 0;
  let messageLevelCount = 0;

  for (const key of input.skippedIds) {
    if (!key) continue;
    if (!isLegacyAttachmentKey(key)) {
      out.add(key);
      continue;
    }

    migratedCount += 1;
    const mid = messageIdFromKey(key);
    if (!mid) {
      out.add(key);
      continue;
    }

    // Old key's second segment was unstable attachmentId — match candidates by message
    const cands = byMessage.get(mid) || [];
    if (cands.length === 1) {
      out.add(candidateStableKey(cands[0]));
      continue;
    }
    if (cands.length > 1) {
      // Prefer exact legacy attachmentId match if any candidate still carries it
      const legacyAtt = key.split('::')[1];
      const hit = cands.find((c) => c.gmailAttachmentId === legacyAtt);
      if (hit) {
        out.add(candidateStableKey(hit));
        continue;
      }
      // Otherwise add stable keys for all candidates on that message
      for (const c of cands) out.add(candidateStableKey(c));
      continue;
    }

    // No candidate record — message-level skip (restorable via Show skipped)
    out.add(messageSkipKey(mid));
    messageLevelCount += 1;
  }

  return {
    skippedIds: [...out],
    migratedCount,
    messageLevelCount,
  };
}

/**
 * True if this attachment should be treated as skipped given the skip set
 * (stable keys + message-level skips).
 */
export function isAttachmentSkipped(
  input: AttachmentKeyInput,
  skippedIds: Iterable<string>,
): boolean {
  const set = skippedIds instanceof Set ? skippedIds : new Set(skippedIds);
  if (set.has(messageSkipKey(input.messageId))) return true;
  if (set.has(stableAttachmentKey(input))) return true;
  // Legacy key still in set
  if (input.attachmentId && set.has(`${input.messageId}::${input.attachmentId}`)) return true;
  return false;
}

/** Index / vault docs: match by messageId + filename (+ size when known). */
export function vaultAttachmentKeys(doc: {
  versions: Array<{
    gmailMessageId?: string;
    gmailAttachmentId?: string;
    gmailPartId?: string;
    fileName?: string;
    sizeBytes?: number;
  }>;
}): string[] {
  const keys: string[] = [];
  for (const v of doc.versions || []) {
    if (!v.gmailMessageId) continue;
    keys.push(
      stableAttachmentKey({
        messageId: v.gmailMessageId,
        partId: v.gmailPartId,
        attachmentId: v.gmailAttachmentId,
        filename: v.fileName,
        size: v.sizeBytes,
      }),
    );
  }
  return keys;
}
