import {
  type BankConnectionDTO,
  type BankExternalAccountDTO,
  type BankReconciliationReviewDTO,
  type BankSyncJobDTO,
  type BankSyncOperationalStatusDTO,
  type BankSyncProviderId,
  type BankSyncTelemetryDTO,
} from '@arth/contracts';
import { v7 as uuidv7 } from 'uuid';
import type { BankSyncRuntimeConfig } from '../../config/index.js';
import { classifySyncedTransaction } from './bank-sync.categorization.js';
import {
  decryptCredentialsBundle,
  decryptSecretText,
  encryptCredentialsBundle,
  encryptSecretText,
} from './bank-sync.crypto.js';
import {
  DEFAULT_BANKSIM_SUBSCRIPTION_EVENTS,
  parseAndValidateBankSimWebhookEnvelope,
  verifyBankSimWebhookHmac,
  WebhookVerificationError,
} from './bank-sync.webhook.js';
import {
  normalizeProviderTransaction,
  normalizeToIstDate,
} from './bank-sync.normalizer.js';
import {
  AccessTokenExpiredError,
  BankSyncDomainError,
  ConsentInactiveError,
  ProviderUnavailableError,
  type IBankSyncProvider,
  type ProviderCredentialsBundle,
} from './bank-sync.provider.js';
import type {
  ClaimedSyncJob,
  IBankSyncRepository,
} from './bank-sync.repository.js';

export interface InitiateConnectionRequest {
  provider_id?: BankSyncProviderId;
  external_customer_id: string;
  external_account_ids: string[];
  scopes?: string[];
  backfill_days?: number;
  poll_interval_seconds?: number;
  redirect_uri?: string;
}

export interface CompleteConnectionRequest {
  external_customer_id: string;
  approved_external_account_ids?: string[];
  authorization_code?: string;
}

function addDaysUtcIsoDate(baseDateStr: string, deltaDays: number): string {
  const dt = new Date(`${baseDateStr}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export interface BankSyncServiceOptions {
  beforeCompleteJobHook?: (
    job: ClaimedSyncJob,
    summary: { ingested: number; deduped: number },
  ) => Promise<void> | void;
}

export class BankSyncService {
  private readonly encryptionKey: string;
  private readonly providers = new Map<BankSyncProviderId, IBankSyncProvider>();
  private readonly beforeCompleteJobHook?: BankSyncServiceOptions['beforeCompleteJobHook'];

  constructor(
    private readonly repo: IBankSyncRepository,
    private readonly config: BankSyncRuntimeConfig,
    providers: IBankSyncProvider[] = [],
    options: BankSyncServiceOptions = {},
  ) {
    this.encryptionKey =
      config.tokenEncryptionKey ||
      'spendsense-dev-banksync-token-encryption-key-replace-in-prod-32ch';
    this.beforeCompleteJobHook = options.beforeCompleteJobHook;
    for (const p of providers) {
      this.providers.set(p.providerId, p);
    }
  }

  registerProvider(provider: IBankSyncProvider): void {
    this.providers.set(provider.providerId, provider);
  }

  private assertEnabledForUser(userId: string): void {
    if (!this.config.enabled) {
      throw new BankSyncDomainError(
        403,
        'FEATURE_DISABLED',
        'BankSync feature is disabled by default unless BANKSYNC_ENABLED=true.',
      );
    }
    if (
      this.config.allowedUserIds.length > 0 &&
      !this.config.allowedUserIds.includes(userId)
    ) {
      throw new BankSyncDomainError(
        403,
        'DEMO_USER_REQUIRED',
        'Simulated BankSync access is restricted to designated demo users.',
      );
    }
  }

  private getProvider(providerId: BankSyncProviderId): IBankSyncProvider {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new BankSyncDomainError(
        400,
        'UNSUPPORTED_PROVIDER',
        `BankSync provider "${providerId}" is not configured.`,
      );
    }
    if (provider.providerId === 'banksim' && !this.config.bankSimProviderEnabled) {
      throw new BankSyncDomainError(
        403,
        'PROVIDER_DISABLED',
        'BankSim sandbox provider is disabled by configuration.',
      );
    }
    if (this.config.enabled && process.env.NODE_ENV === 'production' && provider.isSimulated) {
      throw new BankSyncDomainError(
        403,
        'SANDBOX_BLOCKED_IN_PRODUCTION',
        'Simulated BankSim providers cannot run in production environments.',
      );
    }
    return provider;
  }

  async initiateConnection(
    userId: string,
    input: InitiateConnectionRequest,
  ): Promise<{
    connection: BankConnectionDTO;
    authorization_endpoint: string;
  }> {
    this.assertEnabledForUser(userId);
    const providerId = input.provider_id ?? 'banksim';
    const provider = this.getProvider(providerId);

    const backfillDays = input.backfill_days ?? this.config.defaultBackfillDays;
    if (!Number.isInteger(backfillDays) || backfillDays < 1 || backfillDays > 365) {
      throw new BankSyncDomainError(
        400,
        'VALIDATION_ERROR',
        'backfill_days must be between 1 and 365.',
      );
    }

    const pollIntervalSeconds =
      input.poll_interval_seconds ?? this.config.defaultPollIntervalSeconds;
    if (
      !Number.isInteger(pollIntervalSeconds) ||
      pollIntervalSeconds < 60 ||
      pollIntervalSeconds > 86400
    ) {
      throw new BankSyncDomainError(
        400,
        'VALIDATION_ERROR',
        'poll_interval_seconds must be between 60 and 86400.',
      );
    }

    const todayIst = normalizeToIstDate(new Date().toISOString(), new Date().toISOString().slice(0, 10));
    const fromDate = addDaysUtcIsoDate(todayIst, -(backfillDays - 1));
    const toDate = todayIst;
    const redirectUri = input.redirect_uri ?? 'http://localhost:3000/callback/banksim';
    const scopes =
      input.scopes && input.scopes.length > 0
        ? input.scopes
        : ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'];

    const init = await provider.initiateConsent({
      externalCustomerId: input.external_customer_id,
      externalAccountIds: input.external_account_ids,
      scopes,
      dataFromDate: fromDate,
      dataToDate: toDate,
      redirectUri,
    });

    const tempCredentialsEnc = encryptCredentialsBundle(
      {
        accessToken: '',
        refreshToken: '',
        expiresAtIso: init.consentExpiresAt,
        codeVerifier: `${init.codeVerifier}:::${init.state}:::${redirectUri}`,
      },
      this.encryptionKey,
    );

    const connection = await this.repo.createPendingConnection({
      id: uuidv7(),
      userId,
      providerId: provider.providerId,
      providerInstanceId: provider.providerInstanceId,
      environment: provider.environment,
      isSimulated: provider.isSimulated,
      externalCustomerId: input.external_customer_id,
      consentId: init.consentId,
      consentScopes: init.scopes,
      consentFromDate: init.dataFromDate,
      consentToDate: init.dataToDate,
      consentExpiresAt: init.consentExpiresAt,
      credentialsEnc: tempCredentialsEnc,
      backfillDays,
      pollIntervalSeconds,
    });

    return {
      connection,
      authorization_endpoint: init.authorizationEndpoint,
    };
  }

  async completeConnection(
    userId: string,
    connectionId: string,
    input: CompleteConnectionRequest,
  ): Promise<{
    connection: BankConnectionDTO;
    accounts: BankExternalAccountDTO[];
    initial_job: BankSyncJobDTO | null;
  }> {
    this.assertEnabledForUser(userId);
    const loaded = await this.repo.getConnectionCredentialsEncForUser(userId, connectionId);
    if (!loaded) {
      throw new BankSyncDomainError(404, 'NOT_FOUND', `Bank connection ${connectionId} not found.`);
    }
    const { connection, credentialsEnc } = loaded;
    if (!credentialsEnc || !connection.consent_id) {
      throw new BankSyncDomainError(409, 'INVALID_STATE', 'Connection has no pending consent state.');
    }

    const provider = this.getProvider(connection.provider_id);
    const pendingBundle = decryptCredentialsBundle(credentialsEnc, this.encryptionKey);
    const [codeVerifier, state, redirectUri] = String(pendingBundle.codeVerifier ?? '').split(':::');
    if (!codeVerifier || !state || !redirectUri) {
      throw new BankSyncDomainError(409, 'INVALID_STATE', 'Missing PKCE verifier state.');
    }

    const session = await provider.completeConsent({
      consentId: connection.consent_id,
      externalCustomerId: input.external_customer_id,
      approvedExternalAccountIds: input.approved_external_account_ids,
      redirectUri,
      state,
      codeVerifier,
      authorizationCode: input.authorization_code,
    });

    const accounts = await provider.fetchAccounts(session.credentials);
    const authorizedSet = new Set(session.authorizedAccountIds);
    const filteredAccounts =
      authorizedSet.size > 0
        ? accounts.filter((a) => authorizedSet.has(a.externalAccountId))
        : accounts;

    const finalCredsEnc = encryptCredentialsBundle(session.credentials, this.encryptionKey);

    const activated = await this.repo.activateConnectionAndMapAccounts({
      userId,
      connectionId,
      consentStatus: session.consentStatus,
      consentScopes: session.scopes,
      consentFromDate: session.dataFromDate,
      consentToDate: session.dataToDate,
      consentExpiresAt: session.consentExpiresAt,
      credentialsEnc: finalCredsEnc,
      providerId: provider.providerId,
      providerInstanceId: provider.providerInstanceId,
      isSimulated: provider.isSimulated,
      accounts: filteredAccounts,
      enqueueInitialBackfill: true,
    });

    let finalConnection = activated.connection;
    if (this.config.webhookReceiverUrl && provider.registerWebhookSubscription) {
      try {
        const sub = await provider.registerWebhookSubscription({
          consentId: session.consentId,
          credentials: session.credentials,
          callbackUrl: this.config.webhookReceiverUrl,
          eventTypes: DEFAULT_BANKSIM_SUBSCRIPTION_EVENTS,
          description: 'SpendSense autonomous hybrid bank sync subscription',
        });
        const secretEnc = encryptSecretText(sub.signingSecret, this.encryptionKey);
        await this.repo.saveWebhookSubscriptionForUser({
          userId,
          connectionId,
          subscriptionId: sub.subscriptionId,
          webhookSecretEnc: secretEnc,
          webhookStatus: sub.status,
          callbackUrl: sub.callbackUrl,
        });
        finalConnection = {
          ...activated.connection,
          webhook_subscription_id: sub.subscriptionId,
          webhook_status: sub.status,
          webhook_callback_url: sub.callbackUrl,
        };
      } catch {
        // Polling remains active as automatic fallback if webhook registration fails
        await this.repo.saveWebhookSubscriptionForUser({
          userId,
          connectionId,
          subscriptionId: null,
          webhookSecretEnc: null,
          webhookStatus: 'FAILED',
          callbackUrl: this.config.webhookReceiverUrl,
        });
        finalConnection = {
          ...activated.connection,
          webhook_status: 'FAILED',
          webhook_callback_url: this.config.webhookReceiverUrl,
        };
      }
    }

    return {
      connection: finalConnection,
      accounts: activated.accounts,
      initial_job: activated.initialJob,
    };
  }

  async listConnections(userId: string): Promise<BankConnectionDTO[]> {
    this.assertEnabledForUser(userId);
    return this.repo.listConnectionsForUser(userId);
  }

  async listAccounts(userId: string, connectionId?: string): Promise<BankExternalAccountDTO[]> {
    this.assertEnabledForUser(userId);
    return this.repo.listExternalAccountsForUser(userId, connectionId);
  }

  async listJobs(userId: string, connectionId?: string): Promise<BankSyncJobDTO[]> {
    this.assertEnabledForUser(userId);
    return this.repo.listSyncJobsForUser(userId, connectionId);
  }

  async listReviews(userId: string, status?: string): Promise<BankReconciliationReviewDTO[]> {
    this.assertEnabledForUser(userId);
    return this.repo.listReviewsForUser(userId, status);
  }

  async resolveReview(
    userId: string,
    reviewId: string,
    decision: 'CONFIRMED_MATCH' | 'MARKED_DISTINCT' | 'DISMISSED',
  ): Promise<BankReconciliationReviewDTO> {
    this.assertEnabledForUser(userId);
    const updated = await this.repo.resolveReviewForUser(userId, reviewId, decision);
    if (!updated) {
      throw new BankSyncDomainError(404, 'NOT_FOUND', `Review ${reviewId} not found.`);
    }
    return updated;
  }

  async enqueueManualSync(userId: string, connectionId: string): Promise<BankSyncJobDTO> {
    this.assertEnabledForUser(userId);
    const conn = await this.repo.getConnectionForUser(userId, connectionId);
    if (!conn) {
      throw new BankSyncDomainError(404, 'NOT_FOUND', `Bank connection ${connectionId} not found.`);
    }
    if (conn.connection_status !== 'ACTIVE' || conn.consent_status !== 'ACTIVE') {
      throw new BankSyncDomainError(
        409,
        'CONNECTION_NOT_ACTIVE',
        `Connection status=${conn.connection_status}, consent=${conn.consent_status}.`,
      );
    }
    return this.repo.enqueueSyncJobForUser(userId, connectionId, 'MANUAL_SYNC');
  }

  async revokeConnection(userId: string, connectionId: string, reason?: string): Promise<BankConnectionDTO> {
    this.assertEnabledForUser(userId);
    const loaded = await this.repo.getConnectionCredentialsEncForUser(userId, connectionId);
    if (!loaded) {
      throw new BankSyncDomainError(404, 'NOT_FOUND', `Bank connection ${connectionId} not found.`);
    }

    const { connection, credentialsEnc } = loaded;
    if (credentialsEnc) {
      try {
        const provider = this.getProvider(connection.provider_id);
        const creds = decryptCredentialsBundle(credentialsEnc, this.encryptionKey);
        if (connection.webhook_subscription_id && provider.revokeWebhookSubscription) {
          try {
            await provider.revokeWebhookSubscription(connection.webhook_subscription_id, creds);
          } catch {
            // Non-fatal if remote subscription was already revoked/cleaned up
          }
        }
        if (connection.consent_id) {
          await provider.revokeConsent(connection.consent_id, creds);
        }
      } catch {
        // Always complete local revocation cleanly even if remote provider was already revoked/unreachable
      }
    }

    const updated = await this.repo.markConnectionRevokedForUser(
      userId,
      connectionId,
      reason ?? 'Revoked by account owner',
    );
    return updated!;
  }

  async getOperationalStatus(userId: string): Promise<BankSyncOperationalStatusDTO> {
    this.assertEnabledForUser(userId);
    return this.repo.getOperationalStatusForUser(userId);
  }

  async getSanitizedTelemetry(): Promise<BankSyncTelemetryDTO> {
    if (!this.config.enabled) {
      throw new BankSyncDomainError(
        403,
        'FEATURE_DISABLED',
        'BankSync feature is disabled by default unless BANKSYNC_ENABLED=true.',
      );
    }
    return this.repo.getSanitizedTelemetry();
  }

  async processBankSimWebhook(input: {
    headers: Record<string, string | string[] | undefined>;
    rawBody: Buffer;
    log?: {
      info: (obj: Record<string, unknown>, msg: string) => void;
      warn: (obj: Record<string, unknown>, msg: string) => void;
    };
  }): Promise<{
    statusCode: number;
    accepted: boolean;
    duplicate: boolean;
    eventId: string;
    action: string;
    syncJobId: string | null;
    shouldNudgeWorker: boolean;
  }> {
    if (!this.config.enabled || !this.config.bankSimProviderEnabled) {
      throw new BankSyncDomainError(403, 'FEATURE_DISABLED', 'BankSim webhooks are disabled.');
    }

    const envelope = parseAndValidateBankSimWebhookEnvelope({
      headers: input.headers,
      rawBody: input.rawBody,
    });

    // Resolve user and connection strictly from DB consent mapping — NEVER payload user_id.
    const target = await this.repo.getWebhookTargetByConsent('banksim', envelope.consentId);
    if (!target || !target.webhookSecretEnc) {
      input.log?.warn(
        {
          provider: 'banksim',
          event_id: envelope.eventId,
          event_type: envelope.eventType,
          consent_id: envelope.consentId,
          reason: 'unknown_consent_or_missing_secret',
        },
        'Rejected BankSim webhook for unknown subscription target',
      );
      throw new WebhookVerificationError(
        401,
        'UNKNOWN_WEBHOOK_TARGET',
        'No active BankSim webhook secret is bound to this consent.',
      );
    }

    const signingSecret = decryptSecretText(target.webhookSecretEnc, this.encryptionKey);
    verifyBankSimWebhookHmac({
      secret: signingSecret,
      envelope,
      rawBody: input.rawBody,
    });

    const accepted = await this.repo.acceptWebhookEvent({
      providerId: 'banksim',
      connectionId: target.connection.id,
      userId: target.connection.user_id,
      subscriptionId: target.connection.webhook_subscription_id ?? null,
      eventId: envelope.eventId,
      deliveryId: envelope.deliveryId,
      eventType: envelope.eventType,
      schemaVersion: envelope.schemaVersion,
      consentId: envelope.consentId,
      externalAccountId: envelope.externalAccountId,
      sequenceNo: envelope.sequenceNo,
      occurredAtIso: envelope.occurredAtIso,
      metadata: envelope.sanitizedMetadata,
    });

    input.log?.info(
      {
        provider: 'banksim',
        event_id: envelope.eventId,
        event_type: envelope.eventType,
        connection_id: target.connection.id,
        action: accepted.action,
        duplicate: accepted.duplicate,
        sync_job_id: accepted.syncJobId,
        ignored_payload_user_id: envelope.ignoredPayloadUserId,
      },
      'Accepted verified BankSim webhook into durable inbox',
    );

    return {
      statusCode: accepted.duplicate ? 200 : 202,
      accepted: accepted.accepted,
      duplicate: accepted.duplicate,
      eventId: envelope.eventId,
      action: accepted.action,
      syncJobId: accepted.syncJobId,
      shouldNudgeWorker:
        !accepted.duplicate &&
        (accepted.action === 'ENQUEUED_JOB' || accepted.action === 'COALESCED_PENDING'),
    };
  }

  private computeDateWindow(job: ClaimedSyncJob): { fromDate: string; toDate: string } {
    const todayIst = normalizeToIstDate(new Date().toISOString(), new Date().toISOString().slice(0, 10));
    const maxTo = job.consentToDate && job.consentToDate < todayIst ? job.consentToDate : todayIst;
    const backfillStart = addDaysUtcIsoDate(todayIst, -(job.backfillDays - 1));
    const boundedFrom =
      job.consentFromDate && job.consentFromDate > backfillStart ? job.consentFromDate : backfillStart;
    return {
      fromDate: boundedFrom <= maxTo ? boundedFrom : maxTo,
      toDate: maxTo,
    };
  }

  private async runWithAutoRefresh<T>(
    job: ClaimedSyncJob,
    workerId: string,
    credsRef: { current: ProviderCredentialsBundle },
    provider: IBankSyncProvider,
    fn: (creds: ProviderCredentialsBundle) => Promise<T>,
  ): Promise<T> {
    if (new Date(credsRef.current.expiresAtIso).getTime() <= Date.now() + 15_000) {
      credsRef.current = await provider.refreshSession(credsRef.current);
      await this.repo.updateClaimedConnectionCredentials(
        job.jobId,
        workerId,
        job.userId,
        job.connectionId,
        encryptCredentialsBundle(credsRef.current, this.encryptionKey),
      );
    }

    try {
      return await fn(credsRef.current);
    } catch (err) {
      if (err instanceof AccessTokenExpiredError) {
        credsRef.current = await provider.refreshSession(credsRef.current);
        await this.repo.updateClaimedConnectionCredentials(
          job.jobId,
          workerId,
          job.userId,
          job.connectionId,
          encryptCredentialsBundle(credsRef.current, this.encryptionKey),
        );
        return await fn(credsRef.current);
      }
      throw err;
    }
  }

  /**
   * Executes one claimed durable synchronization job across all mapped accounts.
   * Advances each account's cursor strictly per committed page; failed pages never advance cursors.
   */
  async executeClaimedJob(job: ClaimedSyncJob, workerId: string): Promise<void> {
    let pagesFetched = 0;
    let totalIngested = 0;
    let totalDeduped = 0;
    let totalPending = 0;
    let totalFlagged = 0;

    try {
      const provider = this.getProvider(job.providerId);
      if (!job.credentialsEnc || !job.consentId) {
        await this.repo.markClaimedConnectionConsentInactive({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          connectionId: job.connectionId,
          consentStatus: 'ERROR',
          connectionStatus: 'REAUTH_REQUIRED',
          errorCode: 'MISSING_CREDENTIALS',
          errorMessage: 'Connection lacks active provider credentials.',
        });
        await this.repo.completeJob({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          status: 'FAILED',
          pagesFetched: 0,
          transactionsIngested: 0,
          transactionsDeduped: 0,
          pendingStaged: 0,
          reconciliationFlagged: 0,
          errorCode: 'MISSING_CREDENTIALS',
          errorMessage: 'Connection lacks active provider credentials.',
        });
        return;
      }

      const credsRef = {
        current: decryptCredentialsBundle(job.credentialsEnc, this.encryptionKey),
      };

      // Step 2: Verify active consent with provider before fetching banking data
      const consentSnap = await this.runWithAutoRefresh(job, workerId, credsRef, provider, (creds) =>
        provider.validateConsent(job.consentId!, creds),
      );
      if (consentSnap.status !== 'ACTIVE') {
        const errCode = consentSnap.status === 'REVOKED' ? 'CONSENT_REVOKED' : 'CONSENT_EXPIRED';
        const connStatus = consentSnap.status === 'REVOKED' ? 'DISCONNECTED' : 'REAUTH_REQUIRED';
        await this.repo.markClaimedConnectionConsentInactive({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          connectionId: job.connectionId,
          consentStatus: consentSnap.status === 'REVOKED' ? 'REVOKED' : 'EXPIRED',
          connectionStatus: connStatus,
          errorCode: errCode,
          errorMessage: `Provider consent status is ${consentSnap.status}.`,
        });
        await this.repo.completeJob({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          status: 'CANCELLED',
          pagesFetched: 0,
          transactionsIngested: 0,
          transactionsDeduped: 0,
          pendingStaged: 0,
          reconciliationFlagged: 0,
          errorCode: errCode,
          errorMessage: `Consent became ${consentSnap.status}.`,
        });
        return;
      }

      // Step 3: Load mapped accounts, last committed cursors, and user classification context
      const accountStates = await this.repo.getJobAccountCursors(
        job.jobId,
        workerId,
        job.userId,
        job.connectionId,
      );
      const classCtx = await this.repo.loadUserClassificationContext(
        job.jobId,
        workerId,
        job.userId,
      );
      const { fromDate, toDate } = this.computeDateWindow(job);

      for (const acc of accountStates) {
        const balance = consentSnap.scopes.includes('balances:read')
          ? await this.runWithAutoRefresh(job, workerId, credsRef, provider, (creds) =>
              provider.fetchBalance(creds, acc.externalAccountId),
            )
          : null;

        let cursor = acc.cursorToken;
        const effectiveFrom = acc.backfillFromDate ?? fromDate;
        const effectiveTo = toDate >= effectiveFrom ? toDate : effectiveFrom;
        let hasMore = true;
        let guardPages = 0;

        while (hasMore && guardPages < 100) {
          guardPages += 1;
          const page = await this.runWithAutoRefresh(job, workerId, credsRef, provider, (creds) =>
            provider.fetchTransactionsPage({
              credentials: creds,
              externalAccountId: acc.externalAccountId,
              cursor,
              limit: 50,
              fromDate: effectiveFrom,
              toDate: effectiveTo,
              includePending: true,
            }),
          );
          pagesFetched += 1;

          const normalizedBatch = page.items.map((rawItem) => {
            const tx = normalizeProviderTransaction(rawItem, {
              ingestionSource: provider.ingestionSource,
              isSimulated: provider.isSimulated,
            });
            const classification = classifySyncedTransaction({
              tx,
              categories: classCtx.categories,
              merchantRules: classCtx.merchantRules,
              historicalTransactions: classCtx.historicalTransactions,
            });
            return { tx, classification };
          });

          const committed = await this.repo.commitAccountPageBatch({
            jobId: job.jobId,
            workerId,
            userId: job.userId,
            connectionId: job.connectionId,
            providerId: job.providerId,
            providerInstanceId: job.providerInstanceId,
            externalAccountMapId: acc.externalAccountMapId,
            financialAccountId: acc.financialAccountId,
            externalAccountId: acc.externalAccountId,
            financialAccountType: acc.productType,
            isSimulated: job.isSimulated,
            balance: guardPages === 1 ? balance : null,
            items: normalizedBatch,
            nextCursorToken: page.nextCursor ?? cursor,
            syncWatermark: page.syncWatermark,
            backfillFromDate: effectiveFrom,
            backfillToDate: effectiveTo,
            markBackfillCompleted: !page.hasMore,
          });

          totalIngested += committed.ingestedCount;
          totalDeduped += committed.dedupedCount;
          totalPending += committed.pendingStagedCount;
          totalFlagged += committed.reconciliationFlaggedCount;

          cursor = page.nextCursor ?? cursor;
          hasMore = page.hasMore;
        }
      }

      if (this.beforeCompleteJobHook) {
        await this.beforeCompleteJobHook(job, {
          ingested: totalIngested,
          deduped: totalDeduped,
        });
      }

      const nextSyncAtIso = new Date(Date.now() + job.pollIntervalSeconds * 1000).toISOString();
      await this.repo.completeJob({
        jobId: job.jobId,
        workerId,
        userId: job.userId,
        status: 'SUCCEEDED',
        pagesFetched,
        transactionsIngested: totalIngested,
        transactionsDeduped: totalDeduped,
        pendingStaged: totalPending,
        reconciliationFlagged: totalFlagged,
        nextSyncAtIso,
      });
    } catch (err) {
      if (err instanceof ConsentInactiveError) {
        await this.repo.markClaimedConnectionConsentInactive({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          connectionId: job.connectionId,
          consentStatus: err.consentStatus === 'REVOKED' ? 'REVOKED' : 'EXPIRED',
          connectionStatus: err.consentStatus === 'REVOKED' ? 'DISCONNECTED' : 'REAUTH_REQUIRED',
          errorCode: err.code,
          errorMessage: err.message,
        });
        await this.repo.completeJob({
          jobId: job.jobId,
          workerId,
          userId: job.userId,
          status: 'CANCELLED',
          pagesFetched,
          transactionsIngested: totalIngested,
          transactionsDeduped: totalDeduped,
          pendingStaged: totalPending,
          reconciliationFlagged: totalFlagged,
          errorCode: err.code,
          errorMessage: err.message,
        });
        return;
      }

      const retryable = err instanceof ProviderUnavailableError || (err instanceof BankSyncDomainError && err.retryable);
      const errCode = err instanceof BankSyncDomainError ? err.code : 'SYNC_EXECUTION_ERROR';
      const errMsg = err instanceof Error ? err.message.slice(0, 500) : String(err);

      const backoffMs = Math.min(300_000, 1000 * 2 ** Math.max(0, job.attemptCount - 1));
      await this.repo.completeJob({
        jobId: job.jobId,
        workerId,
        userId: job.userId,
        status: retryable && job.attemptCount < job.maxAttempts ? 'PENDING' : 'FAILED',
        pagesFetched,
        transactionsIngested: totalIngested,
        transactionsDeduped: totalDeduped,
        pendingStaged: totalPending,
        reconciliationFlagged: totalFlagged,
        retryAfterMs: retryable ? backoffMs : null,
        errorCode: errCode,
        errorMessage: errMsg,
      });
    }
  }
}
