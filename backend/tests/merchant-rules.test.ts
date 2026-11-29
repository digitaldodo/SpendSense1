import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { v7 as uuidv7 } from 'uuid';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { InMemoryTransactionService } from '../src/modules/transactions/transaction.service.js';
import { InMemoryCategoryService } from '../src/modules/categories/category.service.js';
import { InMemoryPeopleService } from '../src/modules/people/people.service.js';
import { InMemoryDashboardService } from '../src/modules/dashboard/dashboard.service.js';
import { InMemoryMerchantRulesService } from '../src/modules/merchant-rules/merchant-rules.service.js';

describe('Backend Merchant Rules API & User Isolation (RLS Invariants)', () => {
  let app: FastifyInstance;
  let catService: InMemoryCategoryService;
  let userAFoodId: string;
  let userBFoodId: string;

  const userA = {
    userId: '11111111-1111-7111-8111-111111111111',
    email: 'a@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const userB = {
    userId: '22222222-2222-7222-8222-222222222222',
    email: 'b@example.com',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  };

  before(async () => {
    const txService = new InMemoryTransactionService();
    catService = new InMemoryCategoryService();
    txService.seedDefaultCategories(userA.userId);
    txService.seedDefaultCategories(userB.userId);
    catService.seedDefaults(userA.userId);
    catService.seedDefaults(userB.userId);
    const aCats = await catService.listCategories(userA.userId, { type: 'expense', include_archived: false });
    const bCats = await catService.listCategories(userB.userId, { type: 'expense', include_archived: false });
    userAFoodId = aCats.categories[0].id;
    userBFoodId = bCats.categories[0].id;
    txService.categories.push(
      {
        id: userAFoodId,
        user_id: userA.userId,
        name: aCats.categories[0].name,
        type: 'expense',
        icon: null,
        color: null,
        sort_order: 1,
        is_default: true,
        archived_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: userBFoodId,
        user_id: userB.userId,
        name: bCats.categories[0].name,
        type: 'expense',
        icon: null,
        color: null,
        sort_order: 1,
        is_default: true,
        archived_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    );

    app = await buildApp(
      { env: 'test' },
      async (token) => {
        if (token === 'token-a') return userA;
        if (token === 'token-b') return userB;
        throw new Error('Unauthorized');
      },
      txService,
      catService,
      new InMemoryPeopleService(),
      new InMemoryDashboardService(txService, catService),
      undefined,
      undefined,
      undefined,
      new InMemoryMerchantRulesService(catService),
    );
    await app.ready();
  });

  test('rejects unauthenticated requests to /api/v1/merchant-rules', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/merchant-rules' });
    assert.equal(res.statusCode, 401);
  });

  test('creates, toggles, lists, deletes merchant rules and enforces strict cross-user isolation', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant-rules',
      headers: { authorization: 'Bearer token-a' },
      payload: {
        merchant_key: 'r s dairy',
        display_name: 'R S Dairy',
        category_id: userAFoodId,
        transaction_type: 'expense',
        necessity: 'essential',
      },
    });
    assert.equal(createRes.statusCode, 201);
    const createdRuleId = createRes.json().rule.id;

    // Cross-user foreign category binding fails cleanly
    const crossCatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant-rules',
      headers: { authorization: 'Bearer token-a' },
      payload: {
        merchant_key: 'cross test',
        category_id: userBFoodId,
        transaction_type: 'expense',
      },
    });
    assert.equal(crossCatRes.statusCode, 400);

    // User B cannot see or mutate User A's rule
    const listB = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant-rules',
      headers: { authorization: 'Bearer token-b' },
    });
    assert.equal(listB.statusCode, 200);
    assert.equal(listB.json().rules.length, 0);

    const patchB = await app.inject({
      method: 'PATCH',
      url: `/api/v1/merchant-rules/${createdRuleId}`,
      headers: { authorization: 'Bearer token-b' },
      payload: { is_enabled: false },
    });
    assert.equal(patchB.statusCode, 404);

    // User A toggles then deletes
    const patchA = await app.inject({
      method: 'PATCH',
      url: `/api/v1/merchant-rules/${createdRuleId}`,
      headers: { authorization: 'Bearer token-a' },
      payload: { is_enabled: false },
    });
    assert.equal(patchA.statusCode, 200);
    assert.equal(patchA.json().rule.is_enabled, false);

    const delA = await app.inject({
      method: 'DELETE',
      url: `/api/v1/merchant-rules/${createdRuleId}`,
      headers: { authorization: 'Bearer token-a' },
    });
    assert.equal(delA.statusCode, 200);

    // Accepts upgraded hybrid_ml and verified_merchant transaction methods
    const txRes = await app.inject({
      method: 'POST',
      url: '/api/v1/transactions',
      headers: { authorization: 'Bearer token-a' },
      payload: {
        id: uuidv7(),
        amount: '350.00',
        type: 'expense',
        category_id: userAFoodId,
        transaction_date: '2026-11-28',
        payment_method: 'upi',
        necessity: 'optional',
        categorization_method: 'hybrid_ml',
        categorization_model_version: 'spend_hybrid_linear_v2',
        category_verified: true,
      },
    });
    assert.equal(txRes.statusCode, 201);
  });
});
