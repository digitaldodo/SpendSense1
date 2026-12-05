import type {
  BankConnectionEnvironment,
  BankConsentStatus,
  BankSyncProviderId,
} from '@arth/contracts';

export class BankSyncDomainError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ProviderUnavailableError extends BankSyncDomainError {
  constructor(message: string, code = 'PROVIDER_UNAVAILABLE') {
    super(503, code, message, true);
  }
}

export class ConsentInactiveError extends BankSyncDomainError {
  constructor(
    public readonly consentStatus: 'EXPIRED' | 'REVOKED' | 'NOT_ACTIVE',
    message: string,
    code: 'CONSENT_EXPIRED' | 'CONSENT_REVOKED' | 'CONSENT_NOT_ACTIVE',
  ) {
    super(403, code, message, false);
  }
}

export class ProviderResponseError extends BankSyncDomainError {
  constructor(message: string, code = 'INVALID_PROVIDER_RESPONSE', retryable = false) {
    super(502, code, message, retryable);
  }
}

export class AccessTokenExpiredError extends BankSyncDomainError {
  constructor(message = 'Provider access token expired.') {
    super(401, 'TOKEN_EXPIRED', message, true);
  }
}

export interface ProviderCredentialsBundle {
  accessToken: string;
  refreshToken: string;
  expiresAtIso: string;
  codeVerifier?: string;
}

export interface InitiateConsentInput {
  externalCustomerId: string;
  externalAccountIds: string[];
  scopes: string[];
  dataFromDate: string;
  dataToDate: string;
  expiresInSeconds?: number;
  redirectUri: string;
}

export interface InitiateConsentResult {
  consentId: string;
  consentStatus: BankConsentStatus;
  consentExpiresAt: string;
  dataFromDate: string;
  dataToDate: string;
  scopes: string[];
  redirectUri: string;
  state: string;
  codeVerifier: string;
  authorizationEndpoint: string;
}

export interface CompleteConsentInput {
  consentId: string;
  externalCustomerId: string;
  approvedExternalAccountIds?: string[];
  redirectUri: string;
  state: string;
  codeVerifier: string;
  authorizationCode?: string;
}

export interface CompletedConsentSession {
  consentId: string;
  consentStatus: BankConsentStatus;
  authorizedAccountIds: string[];
  scopes: string[];
  dataFromDate: string;
  dataToDate: string;
  consentExpiresAt: string;
  credentials: ProviderCredentialsBundle;
}

export interface ProviderConsentSnapshot {
  consentId: string;
  status: BankConsentStatus;
  scopes: string[];
  dataFromDate: string;
  dataToDate: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface CanonicalProviderAccount {
  externalAccountId: string;
  accountNumberMasked: string;
  ifscCode: string | null;
  institutionName: string;
  productType: string;
  balanceSemantics: string;
  currency: 'INR';
  status: string;
  openedBusinessDate: string;
}

export interface CanonicalProviderBalance {
  externalAccountId: string;
  currency: 'INR';
  ledgerBalancePaise: string;
  availableBalancePaise: string;
  pendingHoldPaise: string;
  overdraftLimitPaise: string;
  reconciled: boolean;
}

export interface CanonicalProviderTransaction {
  externalTransactionId: string;
  providerInternalId: string;
  externalAccountId: string;
  relatedExternalAccountId: string | null;
  reversedExternalTransactionId: string | null;
  changeSeq: string;
  changeType: string;
  status: 'PENDING' | 'BOOKED' | 'FAILED' | 'REVERSED';
  operationType: string;
  direction: 'DEBIT' | 'CREDIT';
  rail: string;
  amountPaise: string;
  currency: 'INR';
  narration: string;
  referenceValue: string | null;
  referenceType: string | null;
  valueDate: string;
  bookedAt: string | null;
  createdAt: string;
}

export interface FetchTransactionsPageInput {
  credentials: ProviderCredentialsBundle;
  externalAccountId: string;
  cursor?: string | null;
  limit?: number;
  fromDate: string;
  toDate: string;
  includePending?: boolean;
}

export interface FetchTransactionsPageResult {
  items: CanonicalProviderTransaction[];
  nextCursor: string | null;
  hasMore: boolean;
  syncWatermark: string;
}

export interface RegisterWebhookSubscriptionInput {
  consentId: string;
  credentials: ProviderCredentialsBundle;
  callbackUrl: string;
  eventTypes: string[];
  description?: string;
}

export interface RegisteredWebhookSubscription {
  subscriptionId: string;
  signingSecret: string;
  callbackUrl: string;
  status: 'ACTIVE' | 'PAUSED' | 'REVOKED';
}

export interface IBankSyncProvider {
  readonly providerId: BankSyncProviderId;
  readonly providerInstanceId: string;
  readonly environment: BankConnectionEnvironment;
  readonly isSimulated: boolean;
  readonly ingestionSource: 'mock_bank_api' | 'account_aggregator';

  initiateConsent(input: InitiateConsentInput): Promise<InitiateConsentResult>;
  completeConsent(input: CompleteConsentInput): Promise<CompletedConsentSession>;
  refreshSession(credentials: ProviderCredentialsBundle): Promise<ProviderCredentialsBundle>;
  validateConsent(
    consentId: string,
    credentials: ProviderCredentialsBundle,
  ): Promise<ProviderConsentSnapshot>;
  revokeConsent(consentId: string, credentials: ProviderCredentialsBundle): Promise<void>;
  fetchAccounts(credentials: ProviderCredentialsBundle): Promise<CanonicalProviderAccount[]>;
  fetchBalance(
    credentials: ProviderCredentialsBundle,
    externalAccountId: string,
  ): Promise<CanonicalProviderBalance>;
  fetchTransactionsPage(input: FetchTransactionsPageInput): Promise<FetchTransactionsPageResult>;
  registerWebhookSubscription?(
    input: RegisterWebhookSubscriptionInput,
  ): Promise<RegisteredWebhookSubscription>;
  revokeWebhookSubscription?(
    subscriptionId: string,
    credentials: ProviderCredentialsBundle,
  ): Promise<void>;
}
