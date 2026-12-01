import { AttachmentDedupeSet } from '../lib/attachmentFilter';
import { isAttachmentSkipped } from '../lib/attachmentKey';
import { classifyWithRules } from '../lib/categorisation';
import { hashBytes } from '../lib/hash';
import {
  attachmentDedupeKey,
  buildKnownDocsQueries,
  buildRelatedMessageQueries,
  extractPolicyNumbers,
  linkRelatedEmailHints,
  vehicleRegistrationsFromVault,
} from '../lib/knownDocsPass';
import { extractIndianRegistrations } from '../lib/indianRegistration';
import { appendScanEvent } from '../lib/scanPersistSlim';
import {
  applyClassificationResult,
  applyTriageBatch,
  cancelScan,
  createScanJob,
  DEFAULT_GMAIL_PAGE_SIZE,
  DEFAULT_TRIAGE_BATCH_SIZE,
  estimateRemaining,
  finalizeDedupeGrouping,
  getActiveStageLabel,
  ingestSearchPage,
  isQuotaError,
  itemIdForAttachment,
  pauseByUser,
  pauseForAuth,
  pauseForQuota,
  resumeScan,
  takeTriageBatch,
} from '../lib/scanPipeline';
import {
  activeRules,
  applyRulesToPending,
  ruleMatchesCandidate,
  SkipRule,
} from '../lib/skipRules';
import { ScanMode, ScanJobState } from '../types/scan';
import { ScanCandidate, VaultIndex } from '../types/document';
import { getAiService, ruleTriage } from './ai';
import { isAuthError } from './auth/errors';
import { getGmailService } from './gmail';
import { yieldToUi } from '../lib/asyncUtils';
import { clearScanJobState, loadScanJobState, saveScanJobState } from './scanPersist';
import { useMocks } from './config';

export type ScanEngineListener = (state: ScanJobState) => void;

const PERSIST_EVERY_STEPS = 5;
const PERSIST_EVERY_MS = 15_000;
/** Max UI notify rate (~4/sec) to reduce main-thread jank. */
const EMIT_MIN_MS = 250;

export class ScanEngine {
  private state: ScanJobState | null = null;
  private running = false;
  private listeners = new Set<ScanEngineListener>();
  private stopRequested: 'pause' | 'cancel' | null = null;
  private vaultDocuments: VaultIndex['documents'] = [];
  /** Gmail attachment keys the user previously skipped — never re-suggest. */
  private skippedAttachmentIds = new Set<string>();
  /** Skip-similar rules (pre-triage + post-classify). */
  private skipRules: SkipRule[] = [];
  /** Fired once when primary + known-docs Gmail listing finishes (scan start ISO). */
  private onGmailListingFinished: ((startedAtIso: string) => void | Promise<void>) | null = null;
  private listingFinishedNotified = false;
  private stepsSincePersist = 0;
  private lastPersistAt = 0;
  /** Cross-email decoration fingerprint dedupe for the active job. */
  private attachmentDedupe = new AttachmentDedupeSet();

  subscribe(listener: ScanEngineListener): () => void {
    this.listeners.add(listener);
    if (this.state) listener(this.state);
    return () => this.listeners.delete(listener);
  }

  getState(): ScanJobState | null {
    return this.state;
  }

  isRunning(): boolean {
    return this.running;
  }

  private lastEmitAt = 0;
  private pendingEmit: ScanJobState | null = null;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  private emit(state: ScanJobState, force = false) {
    this.state = state;
    const terminal = ['completed', 'cancelled', 'paused_quota', 'paused_user', 'idle'].includes(
      state.stage,
    );
    const shouldForce = force || terminal;
    const now = Date.now();
    if (shouldForce || now - this.lastEmitAt >= EMIT_MIN_MS) {
      this.lastEmitAt = now;
      this.pendingEmit = null;
      if (this.emitTimer) {
        clearTimeout(this.emitTimer);
        this.emitTimer = null;
      }
      this.listeners.forEach((l) => l(state));
      return;
    }
    this.pendingEmit = state;
    if (!this.emitTimer) {
      this.emitTimer = setTimeout(() => {
        this.emitTimer = null;
        if (this.pendingEmit) {
          const s = this.pendingEmit;
          this.pendingEmit = null;
          this.lastEmitAt = Date.now();
          this.listeners.forEach((l) => l(s));
        }
      }, EMIT_MIN_MS);
    }
  }

  /** Public debug log for approve/skip failures (scan debug card). */
  logEvent(message: string): void {
    this.note(message);
  }

  private note(message: string, api?: { label: string; status: string }) {
    if (!this.state) {
      // No active job — still allow a one-off event by creating a transient log on null state
      return;
    }
    let next = appendScanEvent(this.state, message);
    next = {
      ...next,
      lastStepAt: new Date().toISOString(),
      lastApiCall: api
        ? { at: new Date().toISOString(), label: api.label, status: api.status }
        : next.lastApiCall ?? null,
    };
    this.emit(next);
  }

  private async persist(force = false): Promise<void> {
    if (!this.state) return;
    this.stepsSincePersist += 1;
    const due =
      force ||
      this.stepsSincePersist >= PERSIST_EVERY_STEPS ||
      Date.now() - this.lastPersistAt >= PERSIST_EVERY_MS;
    if (!due) return;
    this.stepsSincePersist = 0;
    this.lastPersistAt = Date.now();
    await saveScanJobState(this.state);
  }

  async hydrate(): Promise<ScanJobState | null> {
    const loaded = await loadScanJobState();
    if (loaded) this.emit(loaded);
    return loaded;
  }

  setSkippedAttachmentIds(ids: Iterable<string>): void {
    this.skippedAttachmentIds = new Set(ids);
  }

  setSkipRules(rules: SkipRule[] | undefined | null): void {
    this.skipRules = rules ? [...rules] : [];
  }

  getSkipRules(): SkipRule[] {
    return this.skipRules;
  }

  async start(options: {
    mode: ScanMode;
    lookbackDays?: number;
    sinceIso?: string | null;
    vaultIndex: VaultIndex;
    /** In mock mode, force quota after N AI calls for demos */
    mockQuotaAfter?: number;
    skippedAttachmentIds?: Iterable<string>;
    skipRules?: SkipRule[];
    onGmailListingFinished?: (startedAtIso: string) => void | Promise<void>;
  }): Promise<void> {
    this.vaultDocuments = options.vaultIndex.documents;
    if (options.skippedAttachmentIds) {
      this.skippedAttachmentIds = new Set(options.skippedAttachmentIds);
    }
    if (options.skipRules) this.skipRules = [...options.skipRules];
    this.onGmailListingFinished = options.onGmailListingFinished ?? null;
    this.listingFinishedNotified = false;
    if (options.mockQuotaAfter != null || useMocks()) {
      getAiService().__setMockQuotaFailAfter?.(options.mockQuotaAfter ?? 8);
    }

    const vehicleRegs = vehicleRegistrationsFromVault(options.vaultIndex.documents);
    const job = createScanJob({
      mode: options.mode,
      lookbackDays: options.lookbackDays,
      sinceIso: options.sinceIso ?? options.vaultIndex.scanCursorAt ?? options.vaultIndex.lastScanAt,
    });
    job.stage = 'search';
    job.knownDocsQueries = buildKnownDocsQueries({ vehicleRegistrations: vehicleRegs });
    job.knownDocsQueryIndex = 0;
    job.knownDocsPageToken = null;
    job.knownDocsPassDone = false;
    this.stopRequested = null;
    this.stepsSincePersist = 0;
    this.lastPersistAt = 0;
    this.attachmentDedupe = new AttachmentDedupeSet();
    this.emit(
      appendScanEvent(
        job,
        `Scan started (${options.mode}) · known-docs queries: ${job.knownDocsQueries.length}`,
      ),
    );
    await this.persist(true);
    await this.runLoop();
  }

  async resume(
    vaultIndex: VaultIndex,
    options?: {
      skippedAttachmentIds?: Iterable<string>;
      skipRules?: SkipRule[];
      onGmailListingFinished?: (startedAtIso: string) => void | Promise<void>;
    },
  ): Promise<void> {
    this.vaultDocuments = vaultIndex.documents;
    if (options?.skippedAttachmentIds) {
      this.skippedAttachmentIds = new Set(options.skippedAttachmentIds);
    }
    if (options?.skipRules) this.skipRules = [...options.skipRules];
    if (options?.onGmailListingFinished) {
      this.onGmailListingFinished = options.onGmailListingFinished;
    }
    if (!this.state) await this.hydrate();
    if (!this.state) return;
    if (useMocks()) getAiService().__setMockQuotaFailAfter?.(3);
    const next = resumeScan(this.state);
    this.stopRequested = null;
    this.emit(appendScanEvent(next, 'Scan resumed'));
    await this.persist(true);
    await this.runLoop();
  }

  async pause(): Promise<void> {
    this.stopRequested = 'pause';
    if (this.state && !this.running) {
      const next = pauseByUser(this.state);
      this.emit(appendScanEvent(next, 'Paused by user'));
      await this.persist(true);
    }
  }

  async cancel(): Promise<void> {
    this.stopRequested = 'cancel';
    if (this.state) {
      const next = cancelScan(this.state);
      this.emit(appendScanEvent(next, 'Scan cancelled'));
      await this.persist(true);
    }
  }

  /** Stop the loop and clear persisted state (overwrite, never delete Drive files). */
  async reset(): Promise<void> {
    this.stopRequested = 'cancel';
    this.running = false;
    this.state = null;
    await clearScanJobState();
  }

  private async runLoop(): Promise<void> {
    if (this.running || !this.state) return;
    this.running = true;
    try {
      while (this.state && !['completed', 'cancelled', 'paused_quota', 'paused_user'].includes(this.state.stage)) {
        if (this.stopRequested === 'cancel') {
          this.emit(appendScanEvent(cancelScan(this.state), 'Scan cancelled'));
          await this.persist(true);
          break;
        }
        if (this.stopRequested === 'pause') {
          this.emit(appendScanEvent(pauseByUser(this.state), 'Paused by user'));
          await this.persist(true);
          break;
        }

        try {
          if (this.state.stage === 'search' || (this.state.stage === 'idle' && !this.state.gmailSearchDone)) {
            await this.stepSearch();
          } else if (this.state.stage === 'triage' || this.state.stage === 'filter') {
            await this.stepTriage();
          } else if (this.state.stage === 'classify') {
            await this.stepClassify();
          } else if (this.state.stage === 'dedupe') {
            const next = finalizeDedupeGrouping(this.state, new Date().toISOString(), {
              vaultDocuments: this.vaultDocuments,
              allowDemoPlates: useMocks(),
            });
            this.emit(appendScanEvent(next, 'Scan completed'));
            await this.persist(true);
          } else {
            break;
          }
          // Yield so React can paint progress between batches
          await yieldToUi();
        } catch (err) {
          if (isAuthError(err)) {
            const next = pauseForAuth(this.state, {
              message: err instanceof Error ? err.message : 'Session expired — tap to reconnect Google',
              status: (err as { status?: number }).status ?? 401,
            });
            this.emit(appendScanEvent(next, `Auth pause: ${next.quotaPause?.reason}`));
            await this.persist(true);
            break;
          }
          if (isQuotaError(err)) {
            const status = (err as { status?: number }).status;
            const next = pauseForQuota(
              this.state,
              { message: err instanceof Error ? err.message : String(err), status },
              useMocks() ? 30 * 60 * 1000 : 60 * 60 * 1000,
            );
            this.emit(appendScanEvent(next, `Quota pause: ${next.quotaPause?.reason}`));
            await this.persist(true);
            break;
          }
          const msg = err instanceof Error ? err.message : String(err);
          this.note(`Step error: ${msg}`);
          await this.persist(true);
          throw err;
        }

        await this.persist(false);
      }
    } finally {
      this.running = false;
      // Notify UI that the engine stopped (stuck-running detection)
      if (this.state) this.emit({ ...this.state });
    }
  }

  private async notifyListingFinishedIfReady(): Promise<void> {
    if (!this.state || this.listingFinishedNotified) return;
    if (!this.state.gmailSearchDone || !this.state.knownDocsPassDone) return;
    this.listingFinishedNotified = true;
    const startedAt = this.state.createdAt;
    this.note(`Gmail listing finished · cursor → ${startedAt}`);
    try {
      await this.onGmailListingFinished?.(startedAt);
    } catch {
      /* non-fatal */
    }
  }

  /** Drop triage-queue items that match active pre-triage skip rules (no AI cost). */
  private applyPreTriageRulesToQueue(state: ScanJobState): ScanJobState {
    const rules = activeRules(this.skipRules).filter((r) => !r.criteria.typeLabel);
    if (!rules.length || !state.triageQueue.length) return state;

    const items = { ...state.items };
    const keepQueue: string[] = [];
    let filtered = 0;
    for (const id of state.triageQueue) {
      const item = items[id];
      const att = item?.attachment;
      if (!att) {
        keepQueue.push(id);
        continue;
      }
      const hit = rules.find((r) =>
        ruleMatchesCandidate(r.criteria, {
          from: att.from,
          subject: att.subject,
          fileName: att.filename,
        }),
      );
      if (!hit) {
        keepQueue.push(id);
        continue;
      }
      filtered += 1;
      items[id] = { ...item, status: 'filtered_out' };
      // Track on rule for later candidate labeling when classify won't run
      this.skipRules = this.skipRules.map((r) => {
        if (r.id !== hit.id) return r;
        const key = itemIdForAttachment(att);
        return {
          ...r,
          skippedKeys: [...new Set([...(r.skippedKeys || []), key])],
          skippedCount: [...new Set([...(r.skippedKeys || []), key])].length,
          updatedAt: new Date().toISOString(),
        };
      });
    }
    if (!filtered) return state;
    return {
      ...state,
      items,
      triageQueue: keepQueue,
      stats: {
        ...state.stats,
        filteredOut: (state.stats.filteredOut ?? 0) + filtered,
        triageSkipped: (state.stats.triageSkipped ?? 0) + filtered,
      },
    };
  }

  private async stepSearch(): Promise<void> {
    if (!this.state) return;
    const gmail = getGmailService();

    // Primary mailbox query still paging
    if (!this.state.gmailSearchDone) {
      this.note('Gmail search page…', { label: 'gmail.search', status: 'pending' });
      const page = await gmail.searchAttachmentsPage({
        query: this.state.gmailQuery,
        maxResults: useMocks() ? 40 : DEFAULT_GMAIL_PAGE_SIZE,
        pageToken: this.state.gmailPageToken,
      });
      let next = ingestSearchPage(
        this.state,
        page,
        new Date().toISOString(),
        this.attachmentDedupe,
        this.skippedAttachmentIds,
      );
      next = this.applyPreTriageRulesToQueue(next);
      if (useMocks() && next.stats.emailsChecked >= 100) {
        next = {
          ...next,
          gmailSearchDone: true,
          gmailPageToken: null,
          stage: next.triageQueue.length ? 'triage' : next.classifyQueue.length ? 'classify' : 'dedupe',
        };
      }
      next = appendScanEvent(
        next,
        `Search page ${next.stats.pagesFetched}: +${page.attachments.length} attachments → ${next.stage}`,
      );
      next = {
        ...next,
        lastStepAt: new Date().toISOString(),
        lastApiCall: { at: new Date().toISOString(), label: 'gmail.search', status: '200' },
      };
      this.emit(next);
      return;
    }

    // Known-important-docs pass (no date limit) — after primary search finishes
    if (!this.state.knownDocsPassDone) {
      await this.stepKnownDocsPass();
      return;
    }

    await this.notifyListingFinishedIfReady();

    // Both passes done — advance
    const stage = this.state.triageQueue.length
      ? ('triage' as const)
      : this.state.classifyQueue.length
        ? ('classify' as const)
        : ('dedupe' as const);
    this.emit({
      ...this.state,
      stage,
      updatedAt: new Date().toISOString(),
      lastStepAt: new Date().toISOString(),
    });
  }

  /** Date-unlimited insurer/keyword/vehicle queries; skip already indexed/skipped. */
  private async stepKnownDocsPass(): Promise<void> {
    if (!this.state) return;
    const gmail = getGmailService();
    const queries = this.state.knownDocsQueries?.length
      ? this.state.knownDocsQueries
      : buildKnownDocsQueries({
          vehicleRegistrations: vehicleRegistrationsFromVault(this.vaultDocuments),
        });
    let qi = this.state.knownDocsQueryIndex ?? 0;

    if (qi >= queries.length) {
      const next = {
        ...this.state,
        knownDocsPassDone: true,
        knownDocsQueries: queries,
        stage: this.state.triageQueue.length
          ? ('triage' as const)
          : this.state.classifyQueue.length
            ? ('classify' as const)
            : ('dedupe' as const),
        updatedAt: new Date().toISOString(),
      };
      this.emit(appendScanEvent(next, 'Known-docs pass complete'));
      return;
    }

    const query = queries[qi];
    this.note(`Known-docs query ${qi + 1}/${queries.length}…`, {
      label: 'gmail.knownDocs',
      status: 'pending',
    });
    const page = await gmail.searchAttachmentsPage({
      query,
      maxResults: useMocks() ? 40 : DEFAULT_GMAIL_PAGE_SIZE,
      pageToken: this.state.knownDocsPageToken ?? null,
    });

    const indexedKeys = new Set(
      this.vaultDocuments.flatMap((d) =>
        d.versions
          .filter((v) => v.gmailMessageId && v.gmailAttachmentId)
          .map((v) => attachmentDedupeKey(v.gmailMessageId!, v.gmailAttachmentId!)),
      ),
    );
    const fresh = page.attachments.filter((att) => {
      const key = attachmentDedupeKey(att.messageId, att.attachmentId);
      if (this.state!.items[itemIdForAttachment(att)]) return false;
      if (indexedKeys.has(key)) return false;
      if (
        isAttachmentSkipped(
          {
            messageId: att.messageId,
            partId: att.partId,
            attachmentId: att.attachmentId,
            filename: att.filename,
            size: att.size,
          },
          this.skippedAttachmentIds,
        )
      ) {
        return false;
      }
      return true;
    });

    let next = ingestSearchPage(
      this.state,
      {
        attachments: fresh,
        nextPageToken: page.nextPageToken,
        estimatedTotal: page.estimatedTotal,
        messagesInPage: page.messagesInPage,
      },
      new Date().toISOString(),
      this.attachmentDedupe,
      this.skippedAttachmentIds,
    );
    next = this.applyPreTriageRulesToQueue(next);

    // Keep primary search marked done; advance known-docs pagination
    next = {
      ...next,
      gmailSearchDone: true,
      knownDocsQueries: queries,
      knownDocsPageToken: page.nextPageToken,
      knownDocsQueryIndex: page.nextPageToken ? qi : qi + 1,
      knownDocsPassDone: false,
    };
    if (!page.nextPageToken && qi + 1 >= queries.length) {
      next.knownDocsPassDone = true;
    }

    // Link related policy/reg emails (Email A without PDF → Email B with PDF)
    next = await this.enrichWithRelatedHints(next, fresh);

    // Prefer draining triage/classify before next known-docs page
    if (next.triageQueue.length) next.stage = 'triage';
    else if (next.classifyQueue.length) next.stage = 'classify';
    else if (!next.knownDocsPassDone) next.stage = 'search';
    else next.stage = 'dedupe';

    next = appendScanEvent(
      next,
      `Known-docs [${qi + 1}/${queries.length}]: +${fresh.length} new (of ${page.attachments.length}) → ${next.stage}`,
    );
    this.emit({
      ...next,
      lastStepAt: new Date().toISOString(),
      lastApiCall: { at: new Date().toISOString(), label: 'gmail.knownDocs', status: '200' },
    });
  }

  private async enrichWithRelatedHints(
    state: ScanJobState,
    freshAttachments: import('./gmail/types').GmailAttachmentMeta[],
  ): Promise<ScanJobState> {
    if (!freshAttachments.length) return state;
    const gmail = getGmailService();
    if (!gmail.searchMessageHints) return state;

    const policyNums = new Set<string>();
    const regs = new Set<string>();
    for (const att of freshAttachments) {
      for (const p of extractPolicyNumbers(`${att.subject}\n${att.snippet}`)) policyNums.add(p);
      for (const r of extractIndianRegistrations(`${att.subject}\n${att.snippet}`)) regs.add(r);
    }
    if (!policyNums.size && !regs.size) return state;

    const queries = buildRelatedMessageQueries({
      policyNumbers: [...policyNums].slice(0, 5),
      registrations: [...regs].slice(0, 5),
    }).slice(0, 4);

    const hints = [];
    for (const q of queries) {
      try {
        const page = await gmail.searchMessageHints({ query: q, maxResults: 15 });
        hints.push(...page.messages);
      } catch {
        /* non-fatal */
      }
    }
    if (!hints.length) return state;

    const linked = linkRelatedEmailHints(freshAttachments, hints);
    if (!linked.size) return state;

    // Stash linked hints onto attachment items as snippet enrichment for classify
    const items = { ...state.items };
    for (const [key, hint] of linked) {
      const [messageId, attachmentId] = key.split('::');
      const id = itemIdForAttachment({
        messageId,
        attachmentId,
      } as import('./gmail/types').GmailAttachmentMeta);
      const item = items[id];
      if (!item?.attachment) continue;
      const extra = [
        hint.registrationNumber ? `Vehicle ${hint.registrationNumber}` : '',
        hint.referenceNumber ? `Policy ${hint.referenceNumber}` : '',
        hint.issuerHint || '',
        hint.linkedFromSubject || '',
      ]
        .filter(Boolean)
        .join(' · ');
      items[id] = {
        ...item,
        attachment: {
          ...item.attachment,
          snippet: [item.attachment.snippet, extra].filter(Boolean).join(' · '),
        },
      };
    }
    return { ...state, items };
  }

  private async stepTriage(): Promise<void> {
    if (!this.state) return;
    // Apply pre-triage skip rules before any AI call
    const preFiltered = this.applyPreTriageRulesToQueue(this.state);
    if (preFiltered !== this.state) {
      this.emit(preFiltered);
    }
    const batch = takeTriageBatch(preFiltered, useMocks() ? 6 : DEFAULT_TRIAGE_BATCH_SIZE);
    if (!batch.length) {
      const next = {
        ...preFiltered,
        stage: preFiltered.classifyQueue.length
          ? ('classify' as const)
          : !preFiltered.gmailSearchDone
            ? ('search' as const)
            : ('dedupe' as const),
        updatedAt: new Date().toISOString(),
        lastStepAt: new Date().toISOString(),
      };
      this.emit(next);
      return;
    }

    const ai = getAiService();
    const triageInput = batch.map((b) => ({
      id: b.id,
      attachment: {
        from: b.attachment.from,
        subject: b.attachment.subject,
        filename: b.attachment.filename,
        mimeType: b.attachment.mimeType,
        snippet: b.attachment.snippet,
        size: b.attachment.size,
      },
    }));

    let decisions;
    let warning: string | null = null;
    this.note(`AI triage batch (${batch.length})…`, { label: 'ai.triage', status: 'pending' });
    try {
      decisions = await ai.triageBatch(triageInput);
      this.note(`AI triage ok (${batch.length})`, { label: 'ai.triage', status: '200' });
    } catch (err) {
      if (isQuotaError(err) || isAuthError(err)) throw err;
      decisions = ruleTriage(triageInput);
      warning =
        err instanceof Error
          ? `AI triage unavailable (${err.message}); using rule triage`
          : 'AI triage unavailable; using rule triage';
      this.note(warning, { label: 'ai.triage', status: 'fallback' });
    }
    const next = {
      ...applyTriageBatch(preFiltered, decisions),
      lastWarning: warning ?? preFiltered.lastWarning ?? null,
      lastStepAt: new Date().toISOString(),
    };
    this.emit(next);
  }

  private async stepClassify(): Promise<void> {
    if (!this.state) return;
    const itemId = this.state.classifyQueue[0];
    if (!itemId) {
      this.emit({
        ...this.state,
        stage: this.state.triageQueue.length
          ? 'triage'
          : !this.state.gmailSearchDone
            ? 'search'
            : 'dedupe',
        updatedAt: new Date().toISOString(),
        lastStepAt: new Date().toISOString(),
      });
      return;
    }

    const item = this.state.items[itemId];
    if (!item?.attachment) {
      this.emit({
        ...this.state,
        classifyQueue: this.state.classifyQueue.filter((id) => id !== itemId),
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    const gmail = getGmailService();
    const ai = getAiService();
    let contentHash: string | undefined;
    let classification;

    try {
      this.note(`Classify ${item.attachment.filename}`, { label: 'gmail.attachment', status: 'pending' });
      const content = await gmail.getAttachment(
        item.attachment.messageId,
        item.attachment.attachmentId,
        item.attachment,
      );
      contentHash = await hashBytes(content.dataBase64);
      const hasKey = await ai.hasApiKey();
      classification = hasKey
        ? await ai.classifyDocument({
            fileName: item.attachment.filename,
            mimeType: item.attachment.mimeType,
            dataBase64: content.dataBase64,
            subject: item.attachment.subject,
            from: item.attachment.from,
            textExcerpt: item.attachment.snippet,
          })
        : classifyWithRules({
            subject: item.attachment.subject,
            from: item.attachment.from,
            fileName: item.attachment.filename,
            mimeType: item.attachment.mimeType,
            snippet: item.attachment.snippet,
          });
      this.note(`Classified ${item.attachment.filename}`, { label: 'ai.classify', status: '200' });
    } catch (err) {
      if (isQuotaError(err) || isAuthError(err)) throw err;
      classification = classifyWithRules({
        subject: item.attachment.subject,
        from: item.attachment.from,
        fileName: item.attachment.filename,
        mimeType: item.attachment.mimeType,
        snippet: item.attachment.snippet,
      });
      this.note(
        `Classify fallback for ${item.attachment.filename}: ${err instanceof Error ? err.message : String(err)}`,
        { label: 'ai.classify', status: 'fallback' },
      );
    }

    let next = applyClassificationResult(
      this.state,
      itemId,
      classification,
      contentHash,
      this.vaultDocuments,
      new Date().toISOString(),
      { allowDemoPlates: useMocks(), skippedAttachmentIds: this.skippedAttachmentIds },
    );

    // Type (and combined) rules after classification
    if (next.candidates.length && activeRules(this.skipRules).some((r) => r.criteria.typeLabel)) {
      const applied = applyRulesToPending(next.candidates, this.skipRules, 'post_classify');
      this.skipRules = applied.rules;
      for (const key of applied.skippedNow) {
        this.skippedAttachmentIds.add(key);
      }
      next = { ...next, candidates: applied.candidates };
    }

    this.emit({ ...next, lastStepAt: new Date().toISOString() });
  }
}

let engineSingleton: ScanEngine | null = null;

export function getScanEngine(): ScanEngine {
  if (!engineSingleton) engineSingleton = new ScanEngine();
  return engineSingleton;
}

export function resetScanEngine(): void {
  engineSingleton = null;
}

export function scanProgressView(state: ScanJobState): {
  stageLabel: string;
  percent: number;
  estimateLabel: string;
  candidates: ScanCandidate[];
} {
  const est = estimateRemaining(state);
  return {
    stageLabel: getActiveStageLabel(state.stage),
    percent: est.percent,
    estimateLabel: est.label,
    candidates: state.candidates,
  };
}

export { clearScanJobState };
