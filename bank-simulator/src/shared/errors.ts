export class BankSimDomainError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class ValidationError extends BankSimDomainError {
  constructor(message: string) {
    super(400, 'VALIDATION_ERROR', message);
  }
}

export class NotFoundError extends BankSimDomainError {
  constructor(message: string) {
    super(404, 'NOT_FOUND', message);
  }
}

export class ConflictError extends BankSimDomainError {
  constructor(message: string, code = 'CONFLICT') {
    super(409, code, message);
  }
}

export class IdempotencyConflictError extends ConflictError {
  constructor(message = 'Idempotency key reused with a different request payload.') {
    super(message, 'IDEMPOTENCY_CONFLICT');
  }
}

export class InvalidStateTransitionError extends ConflictError {
  constructor(fromStatus: string, toStatus: string) {
    super(
      `Invalid transaction status transition from ${fromStatus} to ${toStatus}.`,
      'INVALID_STATE_TRANSITION',
    );
  }
}

export class InsufficientFundsError extends BankSimDomainError {
  constructor(message = 'Insufficient available funds for requested debit.') {
    super(422, 'INSUFFICIENT_FUNDS', message);
  }
}

export class AccountNotOperableError extends BankSimDomainError {
  constructor(message = 'Account is frozen or closed and cannot process postings.') {
    super(422, 'ACCOUNT_NOT_OPERABLE', message);
  }
}

export class UnsupportedProductError extends BankSimDomainError {
  constructor(productType: string) {
    super(
      422,
      'UNSUPPORTED_PRODUCT_OPERATION',
      `Product type "${productType}" is structurally registered for future phases and does not support deposit-account ledger operations.`,
    );
  }
}
