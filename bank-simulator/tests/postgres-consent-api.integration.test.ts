import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config/index.js';
import { runMigrations } from '../src/database/migrate.js';
import { createDatabasePool } from '../src/database/pool.js';
import { computePkceS256Challenge } from '../src/modules/consent/consent.crypto.js';

const dbUrl = process.env.BANKSIM_DATABASE_URL?.trim();
const requireDb = process.env.BANKSIM_REQUIRE_DB === '1';

if (!dbUrl && requireDb) {
  throw new Error('BANKSIM_REQUIRE_DB=1 was set, but BANKSIM_DATABASE_URL is missing.');
}

const ADMIN_TOKEN = 'banksim-test-simulator-admin-token-001';
const JWT_SECRET = 'banksim-test-consent-jwt-secret-key-at-least-32-chars';

describe(
  'BankSim PostgreSQL External API, Consent & Change-Feed Integration Tests',
  { skip: !dbUrl ? 'BANKSIM_DATABASE_URL not set; skipping live PostgreSQL suite' : false },
  () => {
    let pool: Pool;
    let app: FastifyInstance;

    before(async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        PORT: '3003',
        BANKSIM_DATABASE_URL: dbUrl,
        BANKSIM_JWT_SECRET: JWT_SECRET,
        BANKSIM_SIMULATOR_ADMIN_TOKEN: ADMIN_TOKEN,
        BANKSIM_ACCESS_TOKEN_TTL_SECONDS: '300',
        BANKSIM_REFRESH_TOKEN_TTL_SECONDS: '3600',
        BANKSIM_RATE_LIMIT_MAX: '500',
        BANKSIM_RATE_LIMIT_WINDOW_MS: '60000',
      });

      pool = createDatabasePool(dbUrl!);
      await runMigrations(pool);
      app = await buildApp({ config, pool });
    });

    after(async () => {
      if (app) {
        await app.close();
      }
    });

    async function registerClient(suffix: string) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clients',
        headers: { 'x-banksim-simulator-token': ADMIN_TOKEN },
        payload: {
          client_id: `spendsense-${suffix}`,
          client_name: `SpendSense Client ${suffix}`,
          redirect_uris: ['http://localhost:3000/callback/banksim'],
        },
      });
      assert.equal(res.statusCode, 201, res.body);
      const parsed = JSON.parse(res.body) as {
        client: { client_id: string };
        client_secret: string;
      };
      return {
        clientId: parsed.client.client_id,
        clientSecret: parsed.client_secret,
        redirectUri: 'http://localhost:3000/callback/banksim',
      };
    }

    async function createCustomerWithAccount(opts: {
      suffix: string;
      productType?: 'SAVINGS' | 'CURRENT';
      openingBalancePaise?: string;
      openedDate?: string;
    }) {
      const custRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/customers',
        payload: {
          external_customer_ref: `SIM-CONSENT-${opts.suffix}`,
          full_name: `Synthetic Owner ${opts.suffix}`,
          email: `consent.${opts.suffix.toLowerCase()}@banksim.example`,
          mobile_masked: 'XXXXXX4321',
        },
      });
      assert.equal(custRes.statusCode, 201, custRes.body);
      const customer = JSON.parse(custRes.body).customer as { id: string };

      const accountRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: customer.id,
          product_type: opts.productType ?? 'SAVINGS',
          opening_balance_paise: opts.openingBalancePaise ?? '100000',
          opened_business_date: opts.openedDate ?? '2026-12-01',
        },
      });
      assert.equal(accountRes.statusCode, 201, accountRes.body);
      const account = JSON.parse(accountRes.body).account as { id: string; account_number_masked: string };

      return { customer, account };
    }

    async function completeConsentFlow(opts: {
      client: { clientId: string; clientSecret: string; redirectUri: string };
      customerId: string;
      accountIds: string[];
      approvedAccountIds?: string[];
      scopes: string[];
      fromDate?: string;
      toDate?: string;
      expiresInSeconds?: number;
      verifier?: string;
    }) {
      const verifier =
        opts.verifier ?? 'BankSimPkceVerifier_0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const challenge = computePkceS256Challenge(verifier);
      const state = `state-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

      const createRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': opts.client.clientId,
          'x-banksim-client-secret': opts.client.clientSecret,
        },
        payload: {
          customer_id: opts.customerId,
          account_ids: opts.accountIds,
          scopes: opts.scopes,
          data_from_date: opts.fromDate ?? '2026-12-01',
          data_to_date: opts.toDate ?? '2026-12-31',
          expires_in_seconds: opts.expiresInSeconds ?? 3600,
          redirect_uri: opts.client.redirectUri,
          state,
          code_challenge: challenge,
          code_challenge_method: 'S256',
        },
      });
      assert.equal(createRes.statusCode, 201, createRes.body);
      const created = JSON.parse(createRes.body) as {
        consent: { id: string; status: string };
      };
      assert.equal(created.consent.status, 'PENDING_AUTHORIZATION');

      const authRes = await app.inject({
        method: 'POST',
        url: `/v1/consents/${created.consent.id}/authorize`,
        payload: {
          customer_id: opts.customerId,
          decision: 'APPROVE',
          ...(opts.approvedAccountIds ? { approved_account_ids: opts.approvedAccountIds } : {}),
        },
      });
      assert.equal(authRes.statusCode, 200, authRes.body);
      const authorized = JSON.parse(authRes.body) as {
        consent: { id: string; status: string; authorized_account_ids: string[] };
        authorization_code: string;
        state: string;
        redirect_to: string;
      };
      assert.equal(authorized.consent.status, 'ACTIVE');
      assert.equal(authorized.state, state);
      assert.ok(authorized.redirect_to.includes(`state=${encodeURIComponent(state)}`));

      const tokenRes = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': opts.client.clientId,
          'x-banksim-client-secret': opts.client.clientSecret,
        },
        payload: {
          grant_type: 'authorization_code',
          code: authorized.authorization_code,
          redirect_uri: opts.client.redirectUri,
          code_verifier: verifier,
        },
      });
      assert.equal(tokenRes.statusCode, 200, tokenRes.body);
      const tokens = JSON.parse(tokenRes.body) as {
        token_type: string;
        access_token: string;
        refresh_token: string;
        consent_id: string;
        customer_id: string;
      };
      assert.equal(tokens.token_type, 'Bearer');
      assert.equal(tokens.consent_id, created.consent.id);

      return {
        consentId: created.consent.id,
        verifier,
        authorizationCode: authorized.authorization_code,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
      };
    }

    test('separates client registration, blocks cross-customer & disallowed write scopes, and enforces PKCE + state', async () => {
      // Unauthenticated client registration fails closed (401)
      const noAdminRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/simulator/clients',
        payload: {
          client_id: 'unauthorized-client',
          client_name: 'Unauthorized Client',
          redirect_uris: ['http://localhost:3000/cb'],
        },
      });
      assert.equal(noAdminRes.statusCode, 401);

      const client = await registerClient(`AUTH-${Date.now()}`);
      const ownerA = await createCustomerWithAccount({ suffix: `A-${Date.now()}` });
      const ownerB = await createCustomerWithAccount({ suffix: `B-${Date.now()}` });

      // Add a second account under ownerA (to test partial approval & unauthorized account isolation)
      const accA2Res = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/accounts',
        payload: {
          customer_id: ownerA.customer.id,
          product_type: 'CURRENT',
          opening_balance_paise: '50000',
          opened_business_date: '2026-12-01',
        },
      });
      assert.equal(accA2Res.statusCode, 201);
      const accA2 = JSON.parse(accA2Res.body).account as { id: string };

      const verifier = 'ValidPkceVerifier_1234567890abcdefghijklmnopqrstuvwxyzABCD';
      const challenge = computePkceS256Challenge(verifier);

      // 1. Rejects non-allowlisted redirect URI
      const badRedirectRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          customer_id: ownerA.customer.id,
          account_ids: [ownerA.account.id],
          scopes: ['accounts:read'],
          data_from_date: '2026-12-01',
          data_to_date: '2026-12-31',
          redirect_uri: 'https://evil.example/steal',
          state: 'state-12345678',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        },
      });
      assert.equal(badRedirectRes.statusCode, 400);

      // 2. Rejects payment/write scope permanently (read-only guarantee)
      const writeScopeRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          customer_id: ownerA.customer.id,
          account_ids: [ownerA.account.id],
          scopes: ['accounts:read', 'payments:write'],
          data_from_date: '2026-12-01',
          data_to_date: '2026-12-31',
          redirect_uri: client.redirectUri,
          state: 'state-12345678',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        },
      });
      assert.equal(writeScopeRes.statusCode, 403);
      assert.equal(JSON.parse(writeScopeRes.body).error, 'SCOPE_NOT_ALLOWED');

      // 3. Blocks attaching another customer's account ID to consent request
      const crossOwnerRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          customer_id: ownerA.customer.id,
          account_ids: [ownerA.account.id, ownerB.account.id],
          scopes: ['accounts:read', 'balances:read'],
          data_from_date: '2026-12-01',
          data_to_date: '2026-12-31',
          redirect_uri: client.redirectUri,
          state: 'state-12345678',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        },
      });
      assert.equal(crossOwnerRes.statusCode, 403);
      assert.equal(JSON.parse(crossOwnerRes.body).error, 'ACCOUNT_OWNERSHIP_VIOLATION');

      // 4. Create valid consent over [A1, A2], customer ownerB cannot approve it, ownerA approves ONLY A1
      const cRes = await app.inject({
        method: 'POST',
        url: '/v1/consents',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          customer_id: ownerA.customer.id,
          account_ids: [ownerA.account.id, accA2.id],
          scopes: ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
          data_from_date: '2026-12-01',
          data_to_date: '2026-12-31',
          redirect_uri: client.redirectUri,
          state: 'state-owner-select',
          code_challenge: challenge,
          code_challenge_method: 'S256',
        },
      });
      assert.equal(cRes.statusCode, 201);
      const consentId = JSON.parse(cRes.body).consent.id as string;

      const wrongApproverRes = await app.inject({
        method: 'POST',
        url: `/v1/consents/${consentId}/authorize`,
        payload: { customer_id: ownerB.customer.id, decision: 'APPROVE' },
      });
      assert.equal(wrongApproverRes.statusCode, 403);
      assert.equal(JSON.parse(wrongApproverRes.body).error, 'ACCOUNT_OWNERSHIP_VIOLATION');

      const approveA1Only = await app.inject({
        method: 'POST',
        url: `/v1/consents/${consentId}/authorize`,
        payload: {
          customer_id: ownerA.customer.id,
          decision: 'APPROVE',
          approved_account_ids: [ownerA.account.id],
        },
      });
      assert.equal(approveA1Only.statusCode, 200);
      const authCode = JSON.parse(approveA1Only.body).authorization_code as string;

      // 5. Wrong PKCE code_verifier rejected before consuming authorization code
      const wrongPkceRes = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: client.redirectUri,
          code_verifier: 'WrongVerifier_0123456789abcdefghijklmnopqrstuvwxyzABCDE',
        },
      });
      assert.equal(wrongPkceRes.statusCode, 401);
      assert.equal(JSON.parse(wrongPkceRes.body).error, 'PKCE_VERIFICATION_FAILED');

      // Valid exchange succeeds and exposes sandbox headers
      const tokenRes = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: client.redirectUri,
          code_verifier: verifier,
        },
      });
      assert.equal(tokenRes.statusCode, 200);
      assert.equal(tokenRes.headers['x-banksim-environment'], 'sandbox');
      assert.equal(tokenRes.headers['x-banksim-simulated-data'], 'true');
      assert.ok(tokenRes.headers['x-request-id']);
      const { access_token: accessToken } = JSON.parse(tokenRes.body) as { access_token: string };

      // 6. Authorized account works; unapproved account A2 and other owner B1 return 403 ACCOUNT_NOT_AUTHORIZED
      const listRes = await app.inject({
        method: 'GET',
        url: '/v1/accounts',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      assert.equal(listRes.statusCode, 200);
      const listed = JSON.parse(listRes.body) as { accounts: Array<{ id: string }> };
      assert.deepEqual(
        listed.accounts.map((a) => a.id),
        [ownerA.account.id],
      );

      const unapprovedRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${accA2.id}`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      assert.equal(unapprovedRes.statusCode, 403);
      assert.equal(JSON.parse(unapprovedRes.body).error, 'CONSENT_ACCOUNT_DENIED');

      const foreignRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${ownerB.account.id}/balance`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      assert.equal(foreignRes.statusCode, 403);

      // 7. Replaying consumed authorization_code detects replay & revokes consent tokens immediately
      const replayRes = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'authorization_code',
          code: authCode,
          redirect_uri: client.redirectUri,
          code_verifier: verifier,
        },
      });
      assert.equal(replayRes.statusCode, 401);
      assert.equal(JSON.parse(replayRes.body).error, 'AUTH_CODE_REPLAY');

      const postReplayAccess = await app.inject({
        method: 'GET',
        url: '/v1/accounts',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      assert.equal(postReplayAccess.statusCode, 403);
      assert.equal(JSON.parse(postReplayAccess.body).error, 'CONSENT_REVOKED');
    });

    test('enforces scopes, consent date range, refresh rotation + replay detection, revocation, and expiry', async () => {
      const client = await registerClient(`LIFE-${Date.now()}`);
      const { customer, account } = await createCustomerWithAccount({
        suffix: `SC-${Date.now()}`,
        openingBalancePaise: '900719925474099512', // > Number.MAX_SAFE_INTEGER
      });

      // Token with ONLY accounts:read
      const readOnly = await completeConsentFlow({
        client,
        customerId: customer.id,
        accountIds: [account.id],
        scopes: ['accounts:read'],
        fromDate: '2026-12-01',
        toDate: '2026-12-10',
      });

      // Unauthenticated GET /v1/accounts rejected
      const unauth = await app.inject({ method: 'GET', url: '/v1/accounts' });
      assert.equal(unauth.statusCode, 401);

      // Allowed: GET /v1/accounts/:id
      const okAcc = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}`,
        headers: { authorization: `Bearer ${readOnly.accessToken}` },
      });
      assert.equal(okAcc.statusCode, 200);

      // Forbidden: balances:read, transactions:read, statements:read
      for (const path of [
        `/v1/accounts/${account.id}/balance`,
        `/v1/accounts/${account.id}/transactions`,
        `/v1/accounts/${account.id}/statement`,
      ]) {
        const denied = await app.inject({
          method: 'GET',
          url: path,
          headers: { authorization: `Bearer ${readOnly.accessToken}` },
        });
        assert.equal(denied.statusCode, 403, path);
        assert.equal(JSON.parse(denied.body).error, 'INSUFFICIENT_SCOPE');
      }

      // Token with full read scopes
      const full = await completeConsentFlow({
        client,
        customerId: customer.id,
        accountIds: [account.id],
        scopes: ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
        fromDate: '2026-12-01',
        toDate: '2026-12-10',
      });

      // Large balance serialized strictly as decimal string without precision loss
      const balRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/balance`,
        headers: { authorization: `Bearer ${full.accessToken}` },
      });
      assert.equal(balRes.statusCode, 200);
      assert.equal(JSON.parse(balRes.body).balance.ledger_balance_paise, '900719925474099512');

      // Out-of-window transaction/statement query rejected by consent bounds
      const oobRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions?from_date=2026-11-01&to_date=2026-12-10`,
        headers: { authorization: `Bearer ${full.accessToken}` },
      });
      assert.equal(oobRes.statusCode, 403);
      assert.equal(JSON.parse(oobRes.body).error, 'CONSENT_DATE_RANGE_EXCEEDED');

      // Refresh token rotation succeeds and returns new token pair
      const refresh1Res = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'refresh_token',
          refresh_token: full.refreshToken,
        },
      });
      assert.equal(refresh1Res.statusCode, 200, refresh1Res.body);
      const rotated = JSON.parse(refresh1Res.body) as { access_token: string; refresh_token: string };
      assert.notEqual(rotated.refresh_token, full.refreshToken);

      // Replaying old refresh token revokes entire family immediately
      const replayRefreshRes = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'refresh_token',
          refresh_token: full.refreshToken,
        },
      });
      assert.equal(replayRefreshRes.statusCode, 401);
      assert.equal(JSON.parse(replayRefreshRes.body).error, 'TOKEN_REPLAY');

      const rotatedAfterReplay = await app.inject({
        method: 'POST',
        url: '/v1/oauth/token',
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
        payload: {
          grant_type: 'refresh_token',
          refresh_token: rotated.refresh_token,
        },
      });
      assert.equal(rotatedAfterReplay.statusCode, 401);

      // Explicit DELETE /v1/consents/:consentId immediately invalidates active Bearer token
      const revocable = await completeConsentFlow({
        client,
        customerId: customer.id,
        accountIds: [account.id],
        scopes: ['accounts:read'],
      });
      const getConsentRes = await app.inject({
        method: 'GET',
        url: `/v1/consents/${revocable.consentId}`,
        headers: {
          'x-banksim-client-id': client.clientId,
          'x-banksim-client-secret': client.clientSecret,
        },
      });
      assert.equal(getConsentRes.statusCode, 200);
      assert.equal(JSON.parse(getConsentRes.body).consent.status, 'ACTIVE');

      const deleteRes = await app.inject({
        method: 'DELETE',
        url: `/v1/consents/${revocable.consentId}`,
        headers: { authorization: `Bearer ${revocable.accessToken}` },
      });
      assert.equal(deleteRes.statusCode, 200);
      assert.equal(JSON.parse(deleteRes.body).consent.status, 'REVOKED');

      const afterDelete = await app.inject({
        method: 'GET',
        url: '/v1/accounts',
        headers: { authorization: `Bearer ${revocable.accessToken}` },
      });
      assert.equal(afterDelete.statusCode, 403);
      assert.equal(JSON.parse(afterDelete.body).error, 'CONSENT_REVOKED');

      // Expired consent is denied fail-closed
      const expFlow = await completeConsentFlow({
        client,
        customerId: customer.id,
        accountIds: [account.id],
        scopes: ['accounts:read'],
      });
      await pool.query(
        `UPDATE public.consents SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
        [expFlow.consentId],
      );
      const afterExpiry = await app.inject({
        method: 'GET',
        url: '/v1/accounts',
        headers: { authorization: `Bearer ${expFlow.accessToken}` },
      });
      assert.equal(afterExpiry.statusCode, 403);
      assert.equal(JSON.parse(afterExpiry.body).error, 'CONSENT_EXPIRED');
    });

    test('provides monotonically ordered cursor sync across concurrent txns, pending settlements, reversals, late arrivals, and statements', async () => {
      const client = await registerClient(`FEED-${Date.now()}`);
      const { customer, account } = await createCustomerWithAccount({
        suffix: `FEED-${Date.now()}`,
        openingBalancePaise: '0',
        openedDate: '2026-12-01',
      });

      const session = await completeConsentFlow({
        client,
        customerId: customer.id,
        accountIds: [account.id],
        scopes: ['accounts:read', 'balances:read', 'transactions:read', 'statements:read'],
        fromDate: '2026-12-01',
        toDate: '2026-12-15',
      });

      // Empty change feed before any transactions
      const emptyRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(emptyRes.statusCode, 200);
      const emptyBody = JSON.parse(emptyRes.body);
      assert.deepEqual(emptyBody.items, []);
      assert.equal(emptyBody.has_more, false);
      assert.equal(emptyBody.next_cursor, null);
      assert.equal(emptyBody.sync_watermark, '0');

      // Seed opening funds after checking zero-transaction watermark
      const fundRes = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: account.id,
          operation_type: 'DEPOSIT',
          amount_paise: '500000',
          narration: 'INITIAL DEPOSIT',
          value_date: '2026-12-01',
        },
      });
      assert.equal(fundRes.statusCode, 201);

      // Concurrent bursts on same value_date
      await Promise.all(
        [1000, 2000, 3000, 4000, 5000].map((amt, idx) =>
          app.inject({
            method: 'POST',
            url: '/api/banksim/v1/transactions',
            payload: {
              account_id: account.id,
              operation_type: 'UPI_DEBIT',
              amount_paise: String(amt),
              narration: `BURST-${idx}`,
              value_date: '2026-12-05',
            },
          }),
        ),
      );

      // Paginate limit=2 cleanly across all 6 items (1 deposit + 5 burst debits)
      const seenTxIds: string[] = [];
      let cursor: string | null = null;
      let pageCount = 0;
      do {
        const query = cursor
          ? `?limit=2&include_pending=true&cursor=${encodeURIComponent(cursor)}`
          : '?limit=2&include_pending=true';
        const pageRes = await app.inject({
          method: 'GET',
          url: `/v1/accounts/${account.id}/transactions${query}`,
          headers: { authorization: `Bearer ${session.accessToken}` },
        });
        assert.equal(pageRes.statusCode, 200, pageRes.body);
        const page = JSON.parse(pageRes.body) as {
          items: Array<{ change_seq: string; change_type: string; transaction: { id: string } }>;
          next_cursor: string | null;
          has_more: boolean;
        };
        for (const item of page.items) {
          seenTxIds.push(item.transaction.id);
        }
        cursor = page.next_cursor;
        pageCount += 1;
        if (!page.has_more) {
          break;
        }
      } while (pageCount < 10);

      assert.equal(seenTxIds.length, 6);
      assert.equal(new Set(seenTxIds).size, 6);
      assert.ok(cursor, 'Expected non-null resume cursor after consuming 6 events');

      // Polling again with last cursor produces zero duplicates
      const idlePoll = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions?include_pending=true&cursor=${encodeURIComponent(cursor)}`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(idlePoll.statusCode, 200);
      assert.deepEqual(JSON.parse(idlePoll.body).items, []);

      // Trigger incremental mutations after watermark:
      // 1) Late-arriving backdated credit (2026-12-02)
      const lateCredit = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: account.id,
          operation_type: 'REFUND',
          amount_paise: '7500',
          narration: 'LATE REFUND CREDIT',
          value_date: '2026-12-02',
        },
      });
      assert.equal(lateCredit.statusCode, 201);
      const lateCreditId = JSON.parse(lateCredit.body).transaction.id as string;

      // 2) Pending debit -> settled to BOOKED
      const pendingTx = await app.inject({
        method: 'POST',
        url: '/api/banksim/v1/transactions',
        payload: {
          account_id: account.id,
          operation_type: 'MERCHANT_PURCHASE',
          amount_paise: '12000',
          narration: 'PENDING HOTEL HOLD',
          value_date: '2026-12-06',
          initial_status: 'PENDING',
        },
      });
      const pendingTxId = JSON.parse(pendingTx.body).transaction.id as string;
      const settleTx = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${pendingTxId}/settle`,
      });
      assert.equal(settleTx.statusCode, 200);

      // 3) Reversal of lateCredit creates MARKED_REVERSED + REVERSAL_BOOKED
      const revTx = await app.inject({
        method: 'POST',
        url: `/api/banksim/v1/transactions/${lateCreditId}/reverse`,
        payload: { reason: 'Duplicate refund' },
      });
      assert.equal(revTx.statusCode, 200);

      const deltaRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions?cursor=${encodeURIComponent(cursor)}&include_pending=true`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(deltaRes.statusCode, 200, deltaRes.body);
      const delta = JSON.parse(deltaRes.body) as {
        items: Array<{ change_type: string; transaction: { id: string }; change_seq: string }>;
      };

      const changeTypes = delta.items.map((i) => i.change_type);
      assert.ok(changeTypes.includes('CREATED_PENDING'));
      assert.ok(changeTypes.includes('SETTLED_BOOKED'));
      assert.ok(changeTypes.includes('MARKED_REVERSED'));
      assert.ok(changeTypes.includes('REVERSAL_BOOKED'));

      // Change sequence numbers are strictly ascending
      for (let i = 1; i < delta.items.length; i += 1) {
        assert.ok(BigInt(delta.items[i].change_seq) > BigInt(delta.items[i - 1].change_seq));
      }

      // Tampered cursor and out-of-range limit are rejected cleanly
      const badCursorRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions?cursor=not-valid-base64!`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(badCursorRes.statusCode, 400);
      assert.equal(JSON.parse(badCursorRes.body).error, 'INVALID_CURSOR');

      const badLimitRes = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/transactions?limit=500`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(badLimitRes.statusCode, 400);

      // Statement JSON & CSV endpoints work within consent window
      const stmtJson = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/statement?from_date=2026-12-01&to_date=2026-12-10&format=json`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(stmtJson.statusCode, 200);
      assert.equal(JSON.parse(stmtJson.body).statement.currency, 'INR');

      const stmtCsv = await app.inject({
        method: 'GET',
        url: `/v1/accounts/${account.id}/statement?from_date=2026-12-01&to_date=2026-12-10&format=csv`,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      assert.equal(stmtCsv.statusCode, 200);
      assert.match(String(stmtCsv.headers['content-type']), /^text\/csv/);
      assert.match(
        stmtCsv.body,
        /^account_number_masked,ifsc_code,product_type,from_date,to_date,transaction_date,booked_at,external_transaction_id,reference_number,operation_type,status,narration,debit_paise,credit_paise,running_balance_paise,opening_balance_paise,closing_balance_paise/,
      );
    });

    test('enforces per-route /v1 rate limiting (429) and request body size limit (413)', async () => {
      const rateConfig = loadConfig({
        NODE_ENV: 'test',
        PORT: '3004',
        BANKSIM_DATABASE_URL: dbUrl,
        BANKSIM_JWT_SECRET: JWT_SECRET,
        BANKSIM_SIMULATOR_ADMIN_TOKEN: ADMIN_TOKEN,
        BANKSIM_RATE_LIMIT_MAX: '3',
        BANKSIM_RATE_LIMIT_WINDOW_MS: '60000',
      });
      const ratePool = createDatabasePool(dbUrl!);
      const rateApp = await buildApp({ config: rateConfig, pool: ratePool });

      try {
        // First 3 requests against /v1/* are within budget (even if returning 401/200)
        for (let i = 0; i < 3; i += 1) {
          const okRes = await rateApp.inject({ method: 'GET', url: '/v1/accounts' });
          assert.equal(okRes.statusCode, 401);
          assert.equal(okRes.headers['x-ratelimit-limit'], '3');
        }

        // 4th request exceeds sliding window -> 429 + Retry-After
        const throttled = await rateApp.inject({ method: 'GET', url: '/v1/accounts' });
        assert.equal(throttled.statusCode, 429);
        assert.ok(Number(throttled.headers['retry-after']) >= 1);
        assert.equal(JSON.parse(throttled.body).error, 'RATE_LIMIT_EXCEEDED');

        // Health endpoint remains unthrottled on root scope
        const health = await rateApp.inject({ method: 'GET', url: '/health' });
        assert.equal(health.statusCode, 200);

        // Oversized payload > 64 KiB rejected cleanly with 413 on high-limit instance
        const hugeRes = await app.inject({
          method: 'POST',
          url: '/v1/oauth/token',
          headers: { 'content-type': 'application/json' },
          payload: JSON.stringify({ padding: 'x'.repeat(80_000) }),
        });
        assert.equal(hugeRes.statusCode, 413);
      } finally {
        await rateApp.close();
      }
    });
  },
);
