import type { Pool, PoolClient } from 'pg';
import { v7 as uuidv7 } from 'uuid';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors.js';
import { executeIdempotentTransaction, parseOptionalIdempotencyKey } from '../../shared/idempotency.js';

export interface CustomerDTO {
  id: string;
  external_customer_ref: string;
  full_name: string;
  email: string;
  mobile_masked: string;
  kyc_tier: 'MINIMAL' | 'FULL_SYNTHETIC';
  status: 'ACTIVE' | 'FROZEN' | 'CLOSED';
  created_at: string;
  updated_at: string;
}

export interface CreateCustomerInput {
  external_customer_ref: string;
  full_name: string;
  email: string;
  mobile_masked: string;
  kyc_tier?: 'MINIMAL' | 'FULL_SYNTHETIC';
  idempotency_key?: string;
}

const MOBILE_MASKED_REGEX = /^X{4,8}[0-9]{4}$/;

function validateNonEmptyString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

export function validateCreateCustomerInput(body: unknown): CreateCustomerInput & { kyc_tier: 'MINIMAL' | 'FULL_SYNTHETIC' } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object.');
  }
  const payload = body as Record<string, unknown>;
  const external_customer_ref = validateNonEmptyString(payload.external_customer_ref, 'external_customer_ref', 3, 64);
  const full_name = validateNonEmptyString(payload.full_name, 'full_name', 2, 120);
  const email = validateNonEmptyString(payload.email, 'email', 5, 160).toLowerCase();
  if (!email.includes('@')) {
    throw new ValidationError('email must be a valid synthetic email address.');
  }
  const mobile_masked = validateNonEmptyString(payload.mobile_masked, 'mobile_masked', 8, 12);
  if (!MOBILE_MASKED_REGEX.test(mobile_masked)) {
    throw new ValidationError('mobile_masked must use synthetic masked format such as XXXXXX4321.');
  }

  const kycTier = payload.kyc_tier ?? 'FULL_SYNTHETIC';
  if (kycTier !== 'MINIMAL' && kycTier !== 'FULL_SYNTHETIC') {
    throw new ValidationError('kyc_tier must be MINIMAL or FULL_SYNTHETIC.');
  }

  const idempotency_key = parseOptionalIdempotencyKey(payload.idempotency_key);

  return {
    external_customer_ref,
    full_name,
    email,
    mobile_masked,
    kyc_tier: kycTier,
    idempotency_key,
  };
}

export class BankCustomerService {
  constructor(private readonly pool: Pool) {}

  async createCustomer(
    input: CreateCustomerInput,
  ): Promise<{ customer: CustomerDTO; idempotentReplay: boolean }> {
    const validated = validateCreateCustomerInput(input);

    const res = await executeIdempotentTransaction<{ customer: CustomerDTO }>(
      this.pool,
      'create_customer',
      validated.idempotency_key,
      {
        external_customer_ref: validated.external_customer_ref,
        full_name: validated.full_name,
        email: validated.email,
        mobile_masked: validated.mobile_masked,
        kyc_tier: validated.kyc_tier,
      },
      async (client: PoolClient) => {
        const id = uuidv7();
        try {
          const inserted = await client.query<CustomerDTO>(
            `INSERT INTO public.customers (
               id, external_customer_ref, full_name, email, mobile_masked, kyc_tier
             ) VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, external_customer_ref, full_name, email, mobile_masked, kyc_tier, status, created_at, updated_at`,
            [
              id,
              validated.external_customer_ref,
              validated.full_name,
              validated.email,
              validated.mobile_masked,
              validated.kyc_tier,
            ],
          );
          return {
            statusCode: 201,
            body: { customer: inserted.rows[0] },
          };
        } catch (err) {
          const pgErr = err as { code?: string };
          if (pgErr?.code === '23505') {
            throw new ConflictError('A synthetic customer with that external_customer_ref or email already exists.');
          }
          throw err;
        }
      },
    );

    return {
      customer: res.body.customer,
      idempotentReplay: res.idempotentReplay,
    };
  }

  async getCustomer(customerId: string): Promise<CustomerDTO> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId)) {
      throw new ValidationError('customerId must be a valid UUID.');
    }
    const found = await this.pool.query<CustomerDTO>(
      `SELECT id, external_customer_ref, full_name, email, mobile_masked, kyc_tier, status, created_at, updated_at
       FROM public.customers
       WHERE id = $1`,
      [customerId],
    );
    if (found.rowCount === 0) {
      throw new NotFoundError(`Customer ${customerId} not found.`);
    }
    return found.rows[0];
  }
}
