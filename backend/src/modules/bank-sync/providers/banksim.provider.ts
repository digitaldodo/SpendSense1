import type {
  BankConsentStatus,
  BankSyncProviderId,
} from '@arth/contracts';
import {
  computePkceS256Challenge,
  generateOAuthState,
  generatePkceVerifier,
} from '../bank-sync.crypto.js';
import {
  AccessTokenExpiredError,
  ConsentInactiveError,
  ProviderResponseError,
  ProviderUnavailableError,
  type CanonicalProviderAccount,
  type CanonicalProviderBalance,
  type CanonicalProviderTransaction,
  type CompleteConsentInput,
  type CompletedConsentSession,
  type FetchTransactionsPageInput,
  type FetchTransactionsPageResult,
  type IBankSyncProvider,
  type InitiateConsentInput,
  type InitiateConsentResult,
  type ProviderConsentSnapshot,
  type ProviderCredentialsBundle,
  type RegisteredWebhookSubscription,
  type RegisterWebhookSubscriptionInput,
} from '../bank-sync.provider.js';

export interface BankSimProviderOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  providerInstanceId?: string;
  requestTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function asObj(val: unknown, context: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new ProviderResponseError(`BankSim returned invalid object in ${context}.`);
  }
  return val as Record<string, unknown>;
}

function asStr(val: unknown, field: string): string {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new ProviderResponseError(`BankSim response missing string field "${field}".`);
  }
  return val;
}

function asDecimalIntegerStr(val: unknown, field: string): string {
  if (typeof val !== 'string' || !/^-?\d+$/.test(val)) {
    throw new ProviderResponseError(`BankSim response field "${field}" must be a decimal integer string.`);
  }
  return val;
}

/**
 * Isolated BankSim sandbox HTTP provider.
 * Strictly tagged environment='sandbox', isSimulated=true, ingestionSource='mock_bank_api'.
 */
export class BankSimProvider implements IBankSyncProvider {
  public readonly providerId: BankSyncProviderId = 'banksim';
  public readonly providerInstanceId: string;
  public readonly environment = 'sandbox' as const;
  public readonly isSimulated = true as const;
  public readonly ingestionSource = 'mock_bank_api' as const;

  private readonly baseUrl: string;
  private readonly requestTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: BankSimProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.providerInstanceId = options.providerInstanceId ?? 'banksim-sandbox';
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async requestJson(
    path: string,
    init: {
      method: 'GET' | 'POST' | 'DELETE';
      headers?: Record<string, string>;
      body?: unknown;
    },
  ): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl}${path}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: init.method,
        headers: {
          'Content-Type': 'application/json',
          ...(init.headers ?? {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ProviderUnavailableError(`BankSim unreachable at ${path}: ${msg}`);
    }

    let parsed: Record<string, unknown> = {};
    try {
      parsed = asObj(await res.json(), path);
    } catch (err) {
      if (res.status >= 500) {
        throw new ProviderUnavailableError(`BankSim returned HTTP ${res.status} on ${path}.`);
      }
      throw err instanceof ProviderResponseError
        ? err
        : new ProviderResponseError(`BankSim returned non-JSON response on ${path} (${res.status}).`);
    }

    if (!res.ok) {
      const errCode = typeof parsed.error === 'string' ? parsed.error : `HTTP_${res.status}`;
      const errMsg = typeof parsed.message === 'string' ? parsed.message : `BankSim error ${res.status}`;

      if (errCode === 'TOKEN_EXPIRED') {
        throw new AccessTokenExpiredError(errMsg);
      }
      if (errCode === 'CONSENT_EXPIRED' || errCode === 'REFRESH_TOKEN_EXPIRED') {
        throw new ConsentInactiveError('EXPIRED', errMsg, 'CONSENT_EXPIRED');
      }
      if (errCode === 'CONSENT_REVOKED' || errCode === 'AUTH_CODE_REPLAY' || errCode === 'TOKEN_REPLAY') {
        throw new ConsentInactiveError('REVOKED', errMsg, 'CONSENT_REVOKED');
      }
      if (errCode === 'CONSENT_NOT_ACTIVE') {
        throw new ConsentInactiveError('NOT_ACTIVE', errMsg, 'CONSENT_NOT_ACTIVE');
      }
      if (res.status === 429 || res.status >= 500) {
        throw new ProviderUnavailableError(errMsg, errCode);
      }
      throw new ProviderResponseError(errMsg, errCode, false);
    }

    return parsed;
  }

  private clientHeaders(): Record<string, string> {
    return {
      'x-banksim-client-id': this.options.clientId,
      'x-banksim-client-secret': this.options.clientSecret,
    };
  }

  async initiateConsent(input: InitiateConsentInput): Promise<InitiateConsentResult> {
    const codeVerifier = generatePkceVerifier();
    const state = generateOAuthState();

    const body = await this.requestJson('/v1/consents', {
      method: 'POST',
      headers: this.clientHeaders(),
      body: {
        customer_id: input.externalCustomerId,
        account_ids: input.externalAccountIds,
        scopes: input.scopes,
        data_from_date: input.dataFromDate,
        data_to_date: input.dataToDate,
        expires_in_seconds: input.expiresInSeconds ?? 86_400 * 30,
        redirect_uri: input.redirectUri,
        state,
        code_challenge: computePkceS256Challenge(codeVerifier),
        code_challenge_method: 'S256',
      },
    });

    const consent = asObj(body.consent, 'POST /v1/consents');
    return {
      consentId: asStr(consent.id, 'consent.id'),
      consentStatus: 'PENDING',
      consentExpiresAt: asStr(consent.expires_at, 'consent.expires_at'),
      dataFromDate: asStr(consent.data_from_date, 'consent.data_from_date'),
      dataToDate: asStr(consent.data_to_date, 'consent.data_to_date'),
      scopes: Array.isArray(consent.scopes) ? consent.scopes.map(String) : input.scopes,
      redirectUri: input.redirectUri,
      state,
      codeVerifier,
      authorizationEndpoint: asStr(body.authorization_endpoint, 'authorization_endpoint'),
    };
  }

  async completeConsent(input: CompleteConsentInput): Promise<CompletedConsentSession> {
    let authCode = input.authorizationCode;

    if (!authCode) {
      const authBody = await this.requestJson(`/v1/consents/${input.consentId}/authorize`, {
        method: 'POST',
        body: {
          customer_id: input.externalCustomerId,
          decision: 'APPROVE',
          ...(input.approvedExternalAccountIds
            ? { approved_account_ids: input.approvedExternalAccountIds }
            : {}),
        },
      });
      if (typeof authBody.state === 'string' && authBody.state !== input.state) {
        throw new ProviderResponseError('OAuth state mismatch returned by BankSim.', 'OAUTH_STATE_MISMATCH');
      }
      authCode = asStr(authBody.authorization_code, 'authorization_code');
    }

    const tokenBody = await this.requestJson('/v1/oauth/token', {
      method: 'POST',
      headers: this.clientHeaders(),
      body: {
        grant_type: 'authorization_code',
        code: authCode,
        redirect_uri: input.redirectUri,
        code_verifier: input.codeVerifier,
      },
    });

    const accessToken = asStr(tokenBody.access_token, 'access_token');
    const refreshToken = asStr(tokenBody.refresh_token, 'refresh_token');
    const expiresIn = Number(tokenBody.expires_in ?? 900);
    const expiresAtIso = new Date(Date.now() + expiresIn * 1000).toISOString();

    const consentBody = await this.requestJson(`/v1/consents/${input.consentId}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const consent = asObj(consentBody.consent, 'GET /v1/consents/:id');

    return {
      consentId: asStr(consent.id, 'consent.id'),
      consentStatus: 'ACTIVE',
      authorizedAccountIds: Array.isArray(consent.authorized_account_ids)
        ? consent.authorized_account_ids.map(String)
        : [],
      scopes: Array.isArray(consent.scopes) ? consent.scopes.map(String) : [],
      dataFromDate: asStr(consent.data_from_date, 'consent.data_from_date'),
      dataToDate: asStr(consent.data_to_date, 'consent.data_to_date'),
      consentExpiresAt: asStr(consent.expires_at, 'consent.expires_at'),
      credentials: {
        accessToken,
        refreshToken,
        expiresAtIso,
      },
    };
  }

  async refreshSession(credentials: ProviderCredentialsBundle): Promise<ProviderCredentialsBundle> {
    const tokenBody = await this.requestJson('/v1/oauth/token', {
      method: 'POST',
      headers: this.clientHeaders(),
      body: {
        grant_type: 'refresh_token',
        refresh_token: credentials.refreshToken,
      },
    });

    const expiresIn = Number(tokenBody.expires_in ?? 900);
    return {
      accessToken: asStr(tokenBody.access_token, 'access_token'),
      refreshToken: asStr(tokenBody.refresh_token, 'refresh_token'),
      expiresAtIso: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  async validateConsent(
    consentId: string,
    credentials: ProviderCredentialsBundle,
  ): Promise<ProviderConsentSnapshot> {
    const body = await this.requestJson(`/v1/consents/${consentId}`, {
      method: 'GET',
      headers: this.clientHeaders(),
    });
    const consent = asObj(body.consent, 'GET /v1/consents/:id');
    const rawStatus = asStr(consent.status, 'consent.status');
    const expiresAt = asStr(consent.expires_at, 'consent.expires_at');

    let status: BankConsentStatus = 'PENDING';
    if (rawStatus === 'REVOKED' || consent.revoked_at) {
      status = 'REVOKED';
    } else if (rawStatus === 'EXPIRED' || new Date(expiresAt).getTime() <= Date.now()) {
      status = 'EXPIRED';
    } else if (rawStatus === 'ACTIVE') {
      status = 'ACTIVE';
    }

    // Touch credentials.accessToken lint usage safely
    void credentials.accessToken;

    return {
      consentId: asStr(consent.id, 'consent.id'),
      status,
      scopes: Array.isArray(consent.scopes) ? consent.scopes.map(String) : [],
      dataFromDate: asStr(consent.data_from_date, 'consent.data_from_date'),
      dataToDate: asStr(consent.data_to_date, 'consent.data_to_date'),
      expiresAt,
      revokedAt: typeof consent.revoked_at === 'string' ? consent.revoked_at : null,
    };
  }

  async revokeConsent(consentId: string, credentials: ProviderCredentialsBundle): Promise<void> {
    await this.requestJson(`/v1/consents/${consentId}`, {
      method: 'DELETE',
      headers: {
        ...this.clientHeaders(),
        ...(credentials.accessToken ? { Authorization: `Bearer ${credentials.accessToken}` } : {}),
      },
    });
  }

  async fetchAccounts(credentials: ProviderCredentialsBundle): Promise<CanonicalProviderAccount[]> {
    const body = await this.requestJson('/v1/accounts', {
      method: 'GET',
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
    });
    if (!Array.isArray(body.accounts)) {
      throw new ProviderResponseError('BankSim /v1/accounts did not return accounts array.');
    }

    return body.accounts.map((raw) => {
      const a = asObj(raw, 'account item');
      return {
        externalAccountId: asStr(a.id, 'account.id'),
        accountNumberMasked: asStr(a.account_number_masked, 'account.account_number_masked'),
        ifscCode: typeof a.ifsc_code === 'string' ? a.ifsc_code : null,
        institutionName: asStr(a.institution_name, 'account.institution_name'),
        productType: asStr(a.product_type, 'account.product_type'),
        balanceSemantics: asStr(a.balance_semantics, 'account.balance_semantics'),
        currency: 'INR',
        status: asStr(a.status, 'account.status'),
        openedBusinessDate: asStr(a.opened_business_date, 'account.opened_business_date'),
      };
    });
  }

  async fetchBalance(
    credentials: ProviderCredentialsBundle,
    externalAccountId: string,
  ): Promise<CanonicalProviderBalance> {
    const body = await this.requestJson(`/v1/accounts/${externalAccountId}/balance`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${credentials.accessToken}` },
    });
    const bal = asObj(body.balance, 'balance');
    return {
      externalAccountId: asStr(bal.account_id, 'balance.account_id'),
      currency: 'INR',
      ledgerBalancePaise: asDecimalIntegerStr(bal.ledger_balance_paise, 'ledger_balance_paise'),
      availableBalancePaise: asDecimalIntegerStr(
        bal.available_balance_paise,
        'available_balance_paise',
      ),
      pendingHoldPaise: asDecimalIntegerStr(bal.pending_hold_paise, 'pending_hold_paise'),
      overdraftLimitPaise: asDecimalIntegerStr(bal.overdraft_limit_paise, 'overdraft_limit_paise'),
      reconciled: Boolean(bal.reconciled),
    };
  }

  async fetchTransactionsPage(
    input: FetchTransactionsPageInput,
  ): Promise<FetchTransactionsPageResult> {
    const params = new URLSearchParams();
    params.set('from_date', input.fromDate);
    params.set('to_date', input.toDate);
    params.set('limit', String(input.limit ?? 50));
    if (input.includePending !== false) {
      params.set('include_pending', 'true');
    }
    if (input.cursor) {
      params.set('cursor', input.cursor);
    }

    const body = await this.requestJson(
      `/v1/accounts/${input.externalAccountId}/transactions?${params.toString()}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${input.credentials.accessToken}` },
      },
    );

    if (!Array.isArray(body.items)) {
      throw new ProviderResponseError('BankSim transactions feed missing items array.');
    }

    const items: CanonicalProviderTransaction[] = body.items.map((raw) => {
      const entry = asObj(raw, 'transaction feed item');
      const txn = asObj(entry.transaction, 'transaction feed item.transaction');
      const status = asStr(txn.status, 'transaction.status');
      if (!['PENDING', 'BOOKED', 'FAILED', 'REVERSED'].includes(status)) {
        throw new ProviderResponseError(`Unexpected transaction status "${status}".`);
      }
      const direction = asStr(txn.direction, 'transaction.direction');
      if (direction !== 'DEBIT' && direction !== 'CREDIT') {
        throw new ProviderResponseError(`Unexpected transaction direction "${direction}".`);
      }

      return {
        externalTransactionId: asStr(txn.external_transaction_id, 'transaction.external_transaction_id'),
        providerInternalId: asStr(txn.id, 'transaction.id'),
        externalAccountId: asStr(txn.account_id, 'transaction.account_id'),
        relatedExternalAccountId:
          typeof txn.related_account_id === 'string' ? txn.related_account_id : null,
        reversedExternalTransactionId:
          typeof txn.reversed_transaction_id === 'string' ? txn.reversed_transaction_id : null,
        changeSeq: asDecimalIntegerStr(entry.change_seq, 'change_seq'),
        changeType: asStr(entry.change_type, 'change_type'),
        status: status as CanonicalProviderTransaction['status'],
        operationType: asStr(txn.operation_type, 'transaction.operation_type'),
        direction,
        rail: asStr(txn.rail, 'transaction.rail'),
        amountPaise: asDecimalIntegerStr(txn.amount_paise, 'transaction.amount_paise'),
        currency: 'INR',
        narration: asStr(txn.narration, 'transaction.narration'),
        referenceValue: typeof txn.reference_value === 'string' ? txn.reference_value : null,
        referenceType: typeof txn.reference_type === 'string' ? txn.reference_type : null,
        valueDate: asStr(txn.value_date, 'transaction.value_date'),
        bookedAt: typeof txn.booked_at === 'string' ? txn.booked_at : null,
        createdAt: asStr(txn.created_at, 'transaction.created_at'),
      };
    });

    return {
      items,
      nextCursor: typeof body.next_cursor === 'string' ? body.next_cursor : null,
      hasMore: Boolean(body.has_more),
      syncWatermark: asDecimalIntegerStr(body.sync_watermark, 'sync_watermark'),
    };
  }

  async registerWebhookSubscription(
    input: RegisterWebhookSubscriptionInput,
  ): Promise<RegisteredWebhookSubscription> {
    void input.credentials;
    const body = await this.requestJson('/v1/webhooks/subscriptions', {
      method: 'POST',
      headers: this.clientHeaders(),
      body: {
        consent_id: input.consentId,
        callback_url: input.callbackUrl,
        event_types: input.eventTypes,
        ...(input.description ? { description: input.description } : {}),
      },
    });
    const sub = asObj(body.subscription, 'POST /v1/webhooks/subscriptions subscription');
    const signingSecret = asStr(body.signing_secret, 'signing_secret');
    const rawStatus = asStr(sub.status, 'subscription.status');
    const status =
      rawStatus === 'ACTIVE' || rawStatus === 'PAUSED' || rawStatus === 'REVOKED'
        ? rawStatus
        : 'ACTIVE';

    return {
      subscriptionId: asStr(sub.id, 'subscription.id'),
      signingSecret,
      callbackUrl: asStr(sub.callback_url, 'subscription.callback_url'),
      status,
    };
  }

  async revokeWebhookSubscription(
    subscriptionId: string,
    credentials: ProviderCredentialsBundle,
  ): Promise<void> {
    void credentials;
    await this.requestJson(`/v1/webhooks/subscriptions/${subscriptionId}`, {
      method: 'DELETE',
      headers: this.clientHeaders(),
      body: { reason: 'Connection disconnected or revoked by SpendSense user' },
    });
  }
}
