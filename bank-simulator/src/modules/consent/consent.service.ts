import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import type { BankSimConfig } from '../../config/index.js';
import { withTransaction } from '../../database/pool.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../../shared/errors.js';
import { formatDbCalendarDate, parseCalendarDate, validateDateRange } from '../../shared/ist-date.js';
import {
  generateOpaqueToken,
  hashClientSecret,
  issueConsentAccessToken,
  sha256Hex,
  verifyClientSecret,
  verifyConsentAccessToken,
  verifyPkceS256,
} from './consent.crypto.js';

export const ALLOWED_CONSENT_SCOPES = [
  'accounts:read',
  'balances:read',
  'transactions:read',
  'statements:read',
] as const;

export type ConsentScope = (typeof ALLOWED_CONSENT_SCOPES)[number];

const READ_ONLY_SCOPE_SET = new Set<string>(ALLOWED_CONSENT_SCOPES);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9\-._~]{43,128}$/;

export interface RegisteredClientDTO {
  id: string;
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  allowed_scopes: ConsentScope[];
  can_initiate_payments: false;
  status: 'ACTIVE' | 'SUSPENDED';
  created_at: string;
}

export interface ConsentDTO {
  id: string;
  customer_id: string;
  client_id: string;
  account_ids: string[];
  scopes: ConsentScope[];
  data_from_date: string;
  data_to_date: string;
  status: 'PENDING_AUTHORIZATION' | 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  redirect_uri: string | null;
  oauth_state: string | null;
  expires_at: string;
  authorized_at: string | null;
  revoked_at: string | null;
  revocation_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthorizedConsentContext {
  consent: ConsentDTO;
  clientId: string;
  customerId: string;
  scopes: readonly ConsentScope[];
  accountIds: readonly string[];
}

export interface AuthenticatedClientRow {
  id: string;
  client_id: string;
  client_name: string;
  client_secret_hash: string;
  redirect_uris: string[];
  allowed_scopes: string[];
  can_initiate_payments: boolean;
  status: string;
  created_at: string;
}

function normalizeScopes(rawScopes: unknown, allowedSet: ReadonlySet<string>): ConsentScope[] {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw new ValidationError('scopes must be a non-empty array of read-only BankSim scopes.');
  }
  const unique: ConsentScope[] = [];
  for (const item of rawScopes) {
    if (typeof item !== 'string') {
      throw new ValidationError('Every scope must be a string.');
    }
    const clean = item.trim();
    if (!READ_ONLY_SCOPE_SET.has(clean)) {
      throw new ForbiddenError(
        `Scope "${clean}" is prohibited. BankSim issues strictly read-only scopes (${ALLOWED_CONSENT_SCOPES.join(', ')}) and never authorizes payment initiation.`,
        'SCOPE_NOT_ALLOWED',
      );
    }
    if (!allowedSet.has(clean)) {
      throw new ForbiddenError(
        `Client application is not permitted to request scope "${clean}".`,
        'SCOPE_NOT_ALLOWED',
      );
    }
    if (!unique.includes(clean as ConsentScope)) {
      unique.push(clean as ConsentScope);
    }
  }
  return unique;
}

export class BankConsentService {
  private readonly jwtSecretBytes: Uint8Array;

  constructor(
    private readonly pool: Pool,
    private readonly config: BankSimConfig,
  ) {
    // Ephemeral CSPRNG fallback only in non-production when BANKSIM_JWT_SECRET is unset (never a hardcoded secret).
    const secretStr = config.jwtSecret ?? randomBytes(32).toString('hex');
    this.jwtSecretBytes = new TextEncoder().encode(secretStr);
  }

  async registerClient(input: {
    client_id: string;
    client_name: string;
    client_secret?: string;
    redirect_uris: string[];
    allowed_scopes?: string[];
  }): Promise<{ client: RegisteredClientDTO; client_secret: string }> {
    const clientId = typeof input.client_id === 'string' ? input.client_id.trim() : '';
    if (clientId.length < 3 || clientId.length > 64 || !/^[a-z0-9._-]+$/i.test(clientId)) {
      throw new ValidationError('client_id must be 3..64 alphanumeric/dot/dash/underscore characters.');
    }
    const clientName = typeof input.client_name === 'string' ? input.client_name.trim() : '';
    if (clientName.length < 2 || clientName.length > 120) {
      throw new ValidationError('client_name must be 2..120 characters.');
    }
    if (!Array.isArray(input.redirect_uris)) {
      throw new ValidationError('redirect_uris must be an array of allowed callback URIs.');
    }
    const cleanRedirects: string[] = [];
    for (const rawUri of input.redirect_uris) {
      let parsed: URL;
      try {
        parsed = new URL(String(rawUri));
      } catch {
        throw new ValidationError(`Invalid redirect_uri "${String(rawUri)}".`);
      }
      if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        throw new ValidationError('redirect_uris must use https:// (or http://localhost / 127.0.0.1 for local sandbox).');
      }
      cleanRedirects.push(parsed.toString());
    }

    const scopes = normalizeScopes(
      input.allowed_scopes ?? [...ALLOWED_CONSENT_SCOPES],
      READ_ONLY_SCOPE_SET,
    );

    const plaintextSecret = input.client_secret?.trim() || generateOpaqueToken(32);
    if (plaintextSecret.length < 16) {
      throw new ValidationError('client_secret must be at least 16 characters.');
    }
    const secretHash = hashClientSecret(plaintextSecret);

    try {
      const res = await this.pool.query<Record<string, unknown>>(
        `INSERT INTO public.registered_clients (
           id, client_id, client_name, client_secret_hash, redirect_uris,
           allowed_scopes, can_initiate_payments, status
         ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], FALSE, 'ACTIVE')
         RETURNING id, client_id, client_name, redirect_uris, allowed_scopes, can_initiate_payments, status, created_at`,
        [uuidv7(), clientId, clientName, secretHash, JSON.stringify(cleanRedirects), scopes],
      );
      const row = res.rows[0];
      return {
        client: {
          id: String(row.id),
          client_id: String(row.client_id),
          client_name: String(row.client_name),
          redirect_uris: row.redirect_uris as string[],
          allowed_scopes: row.allowed_scopes as ConsentScope[],
          can_initiate_payments: false,
          status: String(row.status) as 'ACTIVE' | 'SUSPENDED',
          created_at: new Date(String(row.created_at)).toISOString(),
        },
        client_secret: plaintextSecret,
      };
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictError(`Client "${clientId}" is already registered.`);
      }
      throw err;
    }
  }

  async authenticateClient(clientIdRaw: unknown, clientSecretRaw: unknown): Promise<AuthenticatedClientRow> {
    const clientId = typeof clientIdRaw === 'string' ? clientIdRaw.trim() : '';
    const clientSecret = typeof clientSecretRaw === 'string' ? clientSecretRaw.trim() : '';
    if (!clientId || !clientSecret) {
      throw new UnauthorizedError(
        'Missing registered client credentials (x-banksim-client-id and x-banksim-client-secret).',
        'INVALID_CLIENT',
      );
    }

    const res = await this.pool.query<AuthenticatedClientRow>(
      'SELECT * FROM public.registered_clients WHERE client_id = $1',
      [clientId],
    );
    const client = res.rows[0];
    if (!client || !verifyClientSecret(clientSecret, client.client_secret_hash)) {
      throw new UnauthorizedError('Invalid client_id or client_secret.', 'INVALID_CLIENT');
    }
    if (client.status !== 'ACTIVE') {
      throw new ForbiddenError('Client application is suspended.', 'CLIENT_SUSPENDED');
    }
    return client;
  }

  private async fetchConsentDto(client: Pool | PoolClient, consentId: string): Promise<ConsentDTO> {
    if (!UUID_REGEX.test(consentId)) {
      throw new ValidationError('consentId must be a valid UUID.');
    }
    const res = await client.query<Record<string, unknown>>(
      `SELECT c.*,
              coalesce(array_agg(ca.account_id ORDER BY ca.created_at ASC) FILTER (WHERE ca.account_id IS NOT NULL), '{}'::uuid[]) AS account_ids
       FROM public.consents c
       LEFT JOIN public.consent_accounts ca ON ca.consent_id = c.id
       WHERE c.id = $1
       GROUP BY c.id`,
      [consentId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundError(`Consent ${consentId} not found.`);
    }
    const row = res.rows[0];
    return {
      id: String(row.id),
      customer_id: String(row.customer_id),
      client_id: String(row.client_id),
      account_ids: (row.account_ids as string[]).map(String),
      scopes: row.scopes as ConsentScope[],
      data_from_date: formatDbCalendarDate(row.data_from_date as string | Date),
      data_to_date: formatDbCalendarDate(row.data_to_date as string | Date),
      status: String(row.status) as ConsentDTO['status'],
      redirect_uri: row.redirect_uri ? String(row.redirect_uri) : null,
      oauth_state: row.oauth_state ? String(row.oauth_state) : null,
      expires_at: new Date(String(row.expires_at)).toISOString(),
      authorized_at: row.authorized_at ? new Date(String(row.authorized_at)).toISOString() : null,
      revoked_at: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
      revocation_reason: row.revocation_reason ? String(row.revocation_reason) : null,
      created_at: new Date(String(row.created_at)).toISOString(),
      updated_at: new Date(String(row.updated_at)).toISOString(),
    };
  }

  async createConsent(
    registeredClient: AuthenticatedClientRow,
    input: unknown,
  ): Promise<ConsentDTO> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const payload = input as Record<string, unknown>;
    const customerId = typeof payload.customer_id === 'string' ? payload.customer_id.trim() : '';
    if (!UUID_REGEX.test(customerId)) {
      throw new ValidationError('customer_id must be a valid UUID.');
    }

    if (!Array.isArray(payload.account_ids) || payload.account_ids.length === 0) {
      throw new ValidationError('account_ids must be a non-empty array of account UUIDs.');
    }
    const accountIds = [...new Set(payload.account_ids.map((id) => String(id).trim()))];
    for (const accId of accountIds) {
      if (!UUID_REGEX.test(accId)) {
        throw new ValidationError(`Invalid account UUID "${accId}".`);
      }
    }

    const scopes = normalizeScopes(payload.scopes, new Set(registeredClient.allowed_scopes));
    const dataFrom = parseCalendarDate(payload.data_from_date, 'data_from_date');
    const dataTo = parseCalendarDate(payload.data_to_date, 'data_to_date');
    validateDateRange(dataFrom, dataTo);

    const ttlRaw = payload.expires_in_seconds ?? 2_592_000; // 30 days default
    if (typeof ttlRaw !== 'number' || !Number.isInteger(ttlRaw) || ttlRaw < 60 || ttlRaw > 7_776_000) {
      throw new ValidationError('expires_in_seconds must be an integer between 60 and 7776000 (90 days).');
    }

    const codeChallenge =
      typeof payload.code_challenge === 'string' ? payload.code_challenge.trim() : '';
    if (!PKCE_CHALLENGE_REGEX.test(codeChallenge)) {
      throw new ValidationError('code_challenge (PKCE S256 base64url digest, 43..128 chars) is required.');
    }
    const method = payload.code_challenge_method ?? 'S256';
    if (method !== 'S256') {
      throw new ValidationError('Only PKCE code_challenge_method = "S256" is supported.');
    }

    let redirectUri: string | null = null;
    let oauthState: string | null = null;
    if (payload.redirect_uri !== undefined && payload.redirect_uri !== null) {
      const normalized = new URL(String(payload.redirect_uri)).toString();
      if (!registeredClient.redirect_uris.includes(normalized)) {
        throw new ValidationError('redirect_uri is not present in the registered client allowlist.');
      }
      redirectUri = normalized;
      const stateVal = typeof payload.state === 'string' ? payload.state.trim() : '';
      if (stateVal.length < 8 || stateVal.length > 128) {
        throw new ValidationError('state parameter (8..128 chars) is required when redirect_uri is provided.');
      }
      oauthState = stateVal;
    }

    const consentId = uuidv7();
    const expiresAt = new Date(Date.now() + ttlRaw * 1000).toISOString();

    return withTransaction(this.pool, async (client) => {
      const custRes = await client.query<{ status: string }>(
        'SELECT status FROM public.customers WHERE id = $1',
        [customerId],
      );
      if (custRes.rowCount === 0) {
        throw new NotFoundError(`Customer ${customerId} not found.`);
      }

      // Crucial ownership enforcement: caller CANNOT authorize arbitrary accounts by UUID!
      const accRes = await client.query<{ id: string; customer_id: string }>(
        `SELECT id, customer_id FROM public.bank_accounts
         WHERE id = ANY($1::uuid[]) AND is_system_account = FALSE`,
        [accountIds],
      );
      const ownerByAcc = new Map(accRes.rows.map((r) => [r.id, r.customer_id]));
      for (const accId of accountIds) {
        if (ownerByAcc.get(accId) !== customerId) {
          throw new ForbiddenError(
            `Account ${accId} does not belong to customer ${customerId} and cannot be attached to this consent.`,
            'ACCOUNT_OWNERSHIP_VIOLATION',
          );
        }
      }

      await client.query(
        `INSERT INTO public.consents (
           id, customer_id, client_id, scopes, data_from_date, data_to_date,
           status, redirect_uri, oauth_state, code_challenge, code_challenge_method, expires_at
         ) VALUES ($1, $2, $3, $4::text[], $5::date, $6::date, 'PENDING_AUTHORIZATION', $7, $8, $9, 'S256', $10::timestamptz)`,
        [
          consentId,
          customerId,
          registeredClient.client_id,
          scopes,
          dataFrom,
          dataTo,
          redirectUri,
          oauthState,
          codeChallenge,
          expiresAt,
        ],
      );

      for (const accId of accountIds) {
        await client.query(
          'INSERT INTO public.consent_accounts (consent_id, account_id) VALUES ($1, $2)',
          [consentId, accId],
        );
      }

      return this.fetchConsentDto(client, consentId);
    });
  }

  async authorizeConsent(
    consentId: string,
    customerIdRaw: unknown,
    input: { decision?: 'APPROVE' | 'REJECT'; approved_account_ids?: string[] },
  ): Promise<{
    consent: ConsentDTO;
    authorization_code: string | null;
    state: string | null;
    redirect_to: string | null;
  }> {
    const customerId = typeof customerIdRaw === 'string' ? customerIdRaw.trim() : '';
    if (!UUID_REGEX.test(customerId)) {
      throw new UnauthorizedError('Valid synthetic customer_id is required to approve consent.');
    }

    return withTransaction(this.pool, async (client) => {
      const lockRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM public.consents WHERE id = $1 FOR UPDATE',
        [consentId],
      );
      if (lockRes.rowCount === 0) {
        throw new NotFoundError(`Consent ${consentId} not found.`);
      }
      const row = lockRes.rows[0];
      if (String(row.customer_id) !== customerId) {
        throw new ForbiddenError('Consent belongs to a different customer.', 'ACCOUNT_OWNERSHIP_VIOLATION');
      }
      if (String(row.status) !== 'PENDING_AUTHORIZATION') {
        throw new ConflictError(`Consent is ${String(row.status)} and cannot be authorized.`, 'INVALID_CONSENT_STATE');
      }
      if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
        await client.query(`UPDATE public.consents SET status = 'EXPIRED' WHERE id = $1`, [consentId]);
        throw new ForbiddenError('Consent request has expired.', 'CONSENT_EXPIRED');
      }

      const decision = input?.decision ?? 'APPROVE';
      if (decision === 'REJECT') {
        await client.query(
          `UPDATE public.consents
           SET status = 'REVOKED', revoked_at = now(), revocation_reason = 'Rejected by synthetic customer'
           WHERE id = $1`,
          [consentId],
        );
        return {
          consent: await this.fetchConsentDto(client, consentId),
          authorization_code: null,
          state: row.oauth_state ? String(row.oauth_state) : null,
          redirect_to: null,
        };
      }

      if (input?.approved_account_ids !== undefined) {
        if (!Array.isArray(input.approved_account_ids) || input.approved_account_ids.length === 0) {
          throw new ValidationError('approved_account_ids must be non-empty when supplied.');
        }
        const approvedSet = new Set(input.approved_account_ids.map((a) => String(a).trim()));
        const requestedRes = await client.query<{ account_id: string }>(
          'SELECT account_id FROM public.consent_accounts WHERE consent_id = $1',
          [consentId],
        );
        const requestedSet = new Set(requestedRes.rows.map((r) => r.account_id));
        for (const accId of approvedSet) {
          if (!requestedSet.has(accId)) {
            throw new ForbiddenError(`Account ${accId} was not requested on this consent.`);
          }
        }
        await client.query(
          `DELETE FROM public.consent_accounts
           WHERE consent_id = $1 AND NOT (account_id = ANY($2::uuid[]))`,
          [consentId, [...approvedSet]],
        );
      }

      await client.query(
        `UPDATE public.consents
         SET status = 'ACTIVE', authorized_at = now()
         WHERE id = $1`,
        [consentId],
      );

      const authCode = generateOpaqueToken(32);
      const codeExpiresAt = new Date(Date.now() + 120_000).toISOString(); // 2 min TTL

      await client.query(
        `INSERT INTO public.consent_auth_codes (
           code_hash, consent_id, client_id, redirect_uri, code_challenge, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
        [
          sha256Hex(authCode),
          consentId,
          String(row.client_id),
          row.redirect_uri ? String(row.redirect_uri) : null,
          String(row.code_challenge),
          codeExpiresAt,
        ],
      );

      const consent = await this.fetchConsentDto(client, consentId);
      let redirectTo: string | null = null;
      if (consent.redirect_uri) {
        const u = new URL(consent.redirect_uri);
        u.searchParams.set('code', authCode);
        if (consent.oauth_state) u.searchParams.set('state', consent.oauth_state);
        redirectTo = u.toString();
      }

      return {
        consent,
        authorization_code: authCode,
        state: consent.oauth_state,
        redirect_to: redirectTo,
      };
    });
  }

  async exchangeToken(
    registeredClient: AuthenticatedClientRow,
    input: unknown,
  ): Promise<{
    token_type: 'Bearer';
    access_token: string;
    expires_in: number;
    refresh_token: string;
    refresh_expires_in: number;
    scope: string;
    consent_id: string;
    customer_id: string;
  }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Request body must be a JSON object.');
    }
    const payload = input as Record<string, unknown>;
    const grantType = String(payload.grant_type ?? '').trim();

    if (grantType === 'authorization_code') {
      const code = typeof payload.code === 'string' ? payload.code.trim() : '';
      const verifier = typeof payload.code_verifier === 'string' ? payload.code_verifier.trim() : '';
      if (!code || !verifier) {
        throw new ValidationError('code and code_verifier are required for authorization_code grant.');
      }

      const codeHash = sha256Hex(code);

      const outcome = await withTransaction(this.pool, async (client) => {
        const codeRes = await client.query<{
          code_hash: string;
          consent_id: string;
          client_id: string;
          redirect_uri: string | null;
          code_challenge: string;
          expires_at: string;
          consumed_at: string | null;
        }>(
          'SELECT * FROM public.consent_auth_codes WHERE code_hash = $1 FOR UPDATE',
          [codeHash],
        );

        const row = codeRes.rows[0];
        if (!row || row.client_id !== registeredClient.client_id) {
          throw new UnauthorizedError('Invalid authorization code.', 'INVALID_GRANT');
        }

        if (row.consumed_at !== null) {
          // Replay protection: revoke consent and issued refresh tokens in a committed transaction!
          await client.query(
            `UPDATE public.consent_refresh_tokens SET revoked_at = now() WHERE consent_id = $1 AND revoked_at IS NULL`,
            [row.consent_id],
          );
          await client.query(
            `UPDATE public.consents
             SET status = 'REVOKED',
                 revoked_at = COALESCE(revoked_at, now()),
                 revocation_reason = COALESCE(revocation_reason, 'Authorization code replay detected'),
                 updated_at = now()
             WHERE id = $1 AND status = 'ACTIVE'`,
            [row.consent_id],
          );
          return {
            ok: false as const,
            error: new UnauthorizedError('Authorization code replay detected.', 'AUTH_CODE_REPLAY'),
          };
        }

        if (new Date(row.expires_at).getTime() <= Date.now()) {
          throw new UnauthorizedError('Authorization code has expired.', 'AUTH_CODE_EXPIRED');
        }

        if (row.redirect_uri) {
          const reqRedirect =
            typeof payload.redirect_uri === 'string'
              ? new URL(payload.redirect_uri).toString()
              : null;
          if (reqRedirect !== row.redirect_uri) {
            throw new UnauthorizedError('redirect_uri mismatch.', 'INVALID_REDIRECT_URI');
          }
        }

        if (!verifyPkceS256(verifier, row.code_challenge)) {
          throw new UnauthorizedError('Invalid PKCE code_verifier.', 'PKCE_VERIFICATION_FAILED');
        }

        const consent = await this.fetchConsentDto(client, row.consent_id);
        if (consent.status !== 'ACTIVE' || consent.revoked_at !== null) {
          throw new ForbiddenError(`Consent is ${consent.status}.`, 'CONSENT_REVOKED');
        }
        if (new Date(consent.expires_at).getTime() <= Date.now()) {
          throw new ForbiddenError('Consent has expired.', 'CONSENT_EXPIRED');
        }

        await client.query(
          'UPDATE public.consent_auth_codes SET consumed_at = now() WHERE code_hash = $1',
          [codeHash],
        );

        const familyId = uuidv7();
        const refreshPlain = generateOpaqueToken(40);
        const refreshExpiresAt = new Date(
          Date.now() + this.config.refreshTokenTtlSeconds * 1000,
        ).toISOString();

        await client.query(
          `INSERT INTO public.consent_refresh_tokens (
             id, token_hash, consent_id, client_id, family_id, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [
            uuidv7(),
            sha256Hex(refreshPlain),
            consent.id,
            registeredClient.client_id,
            familyId,
            refreshExpiresAt,
          ],
        );

        const issued = await issueConsentAccessToken({
          jwtSecretBytes: this.jwtSecretBytes,
          consentId: consent.id,
          customerId: consent.customer_id,
          clientId: registeredClient.client_id,
          scopes: consent.scopes,
          ttlSeconds: this.config.accessTokenTtlSeconds,
        });

        return {
          ok: true as const,
          data: {
            token_type: 'Bearer' as const,
            access_token: issued.accessToken,
            expires_in: issued.expiresInSeconds,
            refresh_token: refreshPlain,
            refresh_expires_in: this.config.refreshTokenTtlSeconds,
            scope: consent.scopes.join(' '),
            consent_id: consent.id,
            customer_id: consent.customer_id,
          },
        };
      });

      if (!outcome.ok) {
        throw outcome.error;
      }
      return outcome.data;
    }

    if (grantType === 'refresh_token') {
      const refreshToken = typeof payload.refresh_token === 'string' ? payload.refresh_token.trim() : '';
      if (!refreshToken) {
        throw new ValidationError('refresh_token is required for refresh_token grant.');
      }

      const tokenHash = sha256Hex(refreshToken);

      const outcome = await withTransaction(this.pool, async (client) => {
        const tokRes = await client.query<{
          id: string;
          consent_id: string;
          client_id: string;
          family_id: string;
          replaced_by_id: string | null;
          expires_at: string;
          revoked_at: string | null;
        }>(
          'SELECT * FROM public.consent_refresh_tokens WHERE token_hash = $1 FOR UPDATE',
          [tokenHash],
        );

        const row = tokRes.rows[0];
        if (!row || row.client_id !== registeredClient.client_id) {
          throw new UnauthorizedError('Invalid refresh token.', 'INVALID_GRANT');
        }

        if (row.replaced_by_id !== null || row.revoked_at !== null) {
          // Replay protection: commit entire token-family revocation before throwing.
          await client.query(
            `UPDATE public.consent_refresh_tokens SET revoked_at = now()
             WHERE family_id = $1 AND revoked_at IS NULL`,
            [row.family_id],
          );
          return {
            ok: false as const,
            error: new UnauthorizedError(
              'Refresh token replay detected; token family revoked.',
              'TOKEN_REPLAY',
            ),
          };
        }

        if (new Date(row.expires_at).getTime() <= Date.now()) {
          throw new UnauthorizedError('Refresh token has expired.', 'REFRESH_TOKEN_EXPIRED');
        }

        const consent = await this.fetchConsentDto(client, row.consent_id);
        if (consent.status !== 'ACTIVE' || consent.revoked_at !== null) {
          throw new ForbiddenError(`Consent is ${consent.status}.`, 'CONSENT_REVOKED');
        }
        if (new Date(consent.expires_at).getTime() <= Date.now()) {
          throw new ForbiddenError('Consent has expired.', 'CONSENT_EXPIRED');
        }

        const newId = uuidv7();
        const nextRefreshPlain = generateOpaqueToken(40);
        const refreshExpiresAt = new Date(
          Date.now() + this.config.refreshTokenTtlSeconds * 1000,
        ).toISOString();

        await client.query(
          `INSERT INTO public.consent_refresh_tokens (
             id, token_hash, consent_id, client_id, family_id, expires_at
           ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [
            newId,
            sha256Hex(nextRefreshPlain),
            consent.id,
            registeredClient.client_id,
            row.family_id,
            refreshExpiresAt,
          ],
        );

        await client.query(
          `UPDATE public.consent_refresh_tokens
           SET replaced_by_id = $2, revoked_at = now()
           WHERE id = $1`,
          [row.id, newId],
        );

        const issued = await issueConsentAccessToken({
          jwtSecretBytes: this.jwtSecretBytes,
          consentId: consent.id,
          customerId: consent.customer_id,
          clientId: registeredClient.client_id,
          scopes: consent.scopes,
          ttlSeconds: this.config.accessTokenTtlSeconds,
        });

        return {
          ok: true as const,
          data: {
            token_type: 'Bearer' as const,
            access_token: issued.accessToken,
            expires_in: issued.expiresInSeconds,
            refresh_token: nextRefreshPlain,
            refresh_expires_in: this.config.refreshTokenTtlSeconds,
            scope: consent.scopes.join(' '),
            consent_id: consent.id,
            customer_id: consent.customer_id,
          },
        };
      });

      if (!outcome.ok) {
        throw outcome.error;
      }
      return outcome.data;
    }

    throw new ValidationError('Unsupported grant_type. Expected authorization_code or refresh_token.');
  }

  async authorizeBearerRequest(
    authHeader: string | undefined,
    requiredScope: ConsentScope,
    accountId?: string,
    requestedDates?: { fromDate?: string; toDate?: string },
  ): Promise<AuthorizedConsentContext> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing or malformed Authorization Bearer token.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedError('Empty Bearer token.');
    }

    const claims = await verifyConsentAccessToken(token, this.jwtSecretBytes);

    const clientRes = await this.pool.query<{ status: string }>(
      'SELECT status FROM public.registered_clients WHERE client_id = $1',
      [claims.clientId],
    );
    if (clientRes.rowCount === 0 || clientRes.rows[0].status !== 'ACTIVE') {
      throw new ForbiddenError('Client application is inactive or suspended.', 'CLIENT_SUSPENDED');
    }

    const consent = await this.fetchConsentDto(this.pool, claims.consentId);
    if (consent.client_id !== claims.clientId || consent.customer_id !== claims.customerId) {
      throw new ForbiddenError('Token claims do not match consent ownership.', 'INVALID_CONSENT_CLAIMS');
    }
    if (consent.status === 'REVOKED' || consent.revoked_at !== null) {
      throw new ForbiddenError('Consent has been revoked.', 'CONSENT_REVOKED');
    }
    if (new Date(consent.expires_at).getTime() <= Date.now()) {
      await this.pool.query(
        `UPDATE public.consents SET status = 'EXPIRED' WHERE id = $1 AND status = 'ACTIVE'`,
        [consent.id],
      );
      throw new ForbiddenError('Consent has expired.', 'CONSENT_EXPIRED');
    }
    if (consent.status !== 'ACTIVE') {
      throw new ForbiddenError(`Consent is ${consent.status}.`, 'CONSENT_NOT_ACTIVE');
    }

    if (!consent.scopes.includes(requiredScope) || !claims.scopes.includes(requiredScope)) {
      throw new ForbiddenError(
        `Consent lacks required read-only scope "${requiredScope}".`,
        'INSUFFICIENT_SCOPE',
      );
    }

    if (accountId !== undefined) {
      if (!UUID_REGEX.test(accountId)) {
        throw new ValidationError('accountId must be a valid UUID.');
      }
      if (!consent.account_ids.includes(accountId)) {
        throw new ForbiddenError(
          `Account ${accountId} is not authorized by consent ${consent.id}.`,
          'CONSENT_ACCOUNT_DENIED',
        );
      }
      const ownCheck = await this.pool.query<{ customer_id: string }>(
        'SELECT customer_id FROM public.bank_accounts WHERE id = $1 AND is_system_account = FALSE',
        [accountId],
      );
      if (ownCheck.rowCount === 0 || ownCheck.rows[0].customer_id !== consent.customer_id) {
        throw new ForbiddenError('Account ownership mismatch.', 'ACCOUNT_OWNERSHIP_VIOLATION');
      }
    }

    if (requestedDates?.fromDate && requestedDates.fromDate < consent.data_from_date) {
      throw new ForbiddenError(
        `Requested from_date (${requestedDates.fromDate}) precedes authorized consent start (${consent.data_from_date}).`,
        'CONSENT_DATE_RANGE_EXCEEDED',
      );
    }
    if (requestedDates?.toDate && requestedDates.toDate > consent.data_to_date) {
      throw new ForbiddenError(
        `Requested to_date (${requestedDates.toDate}) exceeds authorized consent end (${consent.data_to_date}).`,
        'CONSENT_DATE_RANGE_EXCEEDED',
      );
    }

    return {
      consent,
      clientId: consent.client_id,
      customerId: consent.customer_id,
      scopes: consent.scopes,
      accountIds: consent.account_ids,
    };
  }

  async resolveConsentCaller(params: {
    consentId: string;
    authHeader?: string;
    clientIdHeader?: unknown;
    clientSecretHeader?: unknown;
  }): Promise<void> {
    if (params.authHeader?.startsWith('Bearer ')) {
      const token = params.authHeader.slice('Bearer '.length).trim();
      const claims = await verifyConsentAccessToken(token, this.jwtSecretBytes);
      if (claims.consentId !== params.consentId) {
        throw new ForbiddenError('Bearer token belongs to a different consent.');
      }
      return;
    }

    const client = await this.authenticateClient(params.clientIdHeader, params.clientSecretHeader);
    const consent = await this.fetchConsentDto(this.pool, params.consentId);
    if (consent.client_id !== client.client_id) {
      throw new ForbiddenError('Consent belongs to a different registered client.');
    }
  }

  async getConsent(consentId: string): Promise<ConsentDTO> {
    return this.fetchConsentDto(this.pool, consentId);
  }

  async revokeConsent(consentId: string, reason?: string): Promise<ConsentDTO> {
    const cleanReason = reason?.trim() || 'Revoked via consent management API';
    return withTransaction(this.pool, async (client) => {
      const existing = await this.fetchConsentDto(client, consentId);
      if (existing.status !== 'REVOKED') {
        await client.query(
          `UPDATE public.consents
           SET status = 'REVOKED',
               revoked_at = COALESCE(revoked_at, now()),
               revocation_reason = $2
           WHERE id = $1`,
          [consentId, cleanReason],
        );
      }

      await client.query(
        `UPDATE public.consent_refresh_tokens
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE consent_id = $1`,
        [consentId],
      );

      return this.fetchConsentDto(client, consentId);
    });
  }
}
