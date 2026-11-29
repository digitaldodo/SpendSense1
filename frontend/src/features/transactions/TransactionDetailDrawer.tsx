'use client';

import React from 'react';
import type { TransactionDTO } from '@arth/contracts';
import { formatDateHuman, formatDateTimeIST } from '@/lib/format';
import { Badge } from '@/components/ui/Badge';
import { ModalDialog } from '@/components/ui/overlay';

interface TransactionDetailDrawerProps {
  transaction: TransactionDTO | null;
  isOpen: boolean;
  onClose: () => void;
  onEdit: (txn: TransactionDTO) => void;
  onDelete: (txn: TransactionDTO) => void;
}

export function TransactionDetailDrawer({
  transaction,
  isOpen,
  onClose,
  onEdit,
  onDelete,
}: TransactionDetailDrawerProps) {
  if (!transaction) return null;

  const isIncome = transaction.type === 'income';
  const hasUpdated =
    transaction.updated_at &&
    transaction.created_at &&
    Math.abs(new Date(transaction.updated_at).getTime() - new Date(transaction.created_at).getTime()) > 1000;

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={onClose}
      variant="drawer"
      size="md"
      ariaLabelledBy="txn-detail-title"
      className="flex flex-col p-0 overflow-hidden"
    >
        {/* Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[var(--border-hairline)]">
          <div className="min-w-0 pr-3">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-muted)] block mb-0.5">
              Transaction Details
            </span>
            <h2
              id="txn-detail-title"
              className="text-base font-semibold text-[var(--text-primary)] truncate"
            >
              {transaction.description || transaction.category_name || 'Transaction'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close transaction details"
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1.5 rounded-md hover:bg-[var(--bg-surface-subtle)] transition-colors cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-6">
          {/* Hero Amount & Badges */}
          <div className="p-4 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-xl">
            <span className="text-[11px] font-medium text-[var(--text-muted)] block mb-1">
              Amount
            </span>
            <div
              className={`text-3xl font-mono font-bold tracking-tight ${
                isIncome
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {isIncome ? `+${transaction.formatted_inr}` : `-${transaction.formatted_inr}`}
            </div>

            <div className="flex items-center gap-2 mt-3">
              <Badge variant={isIncome ? 'income' : 'expense'} size="sm" dot={true}>
                {isIncome ? 'Income' : 'Expense'}
              </Badge>

              {transaction.necessity && (
                <Badge variant={transaction.necessity} size="sm" dot={true}>
                  <span className="capitalize">{transaction.necessity}</span>
                </Badge>
              )}
            </div>
          </div>

          {/* Details Table / List */}
          <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-xl bg-[var(--bg-surface)] text-xs">
            {/* Transaction Name */}
            {transaction.description && (
              <div className="flex items-start justify-between p-3 gap-3">
                <span className="text-[var(--text-muted)] font-medium shrink-0">Transaction Name</span>
                <span className="text-[var(--text-primary)] font-medium text-right break-words">
                  {transaction.description}
                </span>
              </div>
            )}

            {/* Category */}
            <div className="flex items-center justify-between p-3 gap-3">
              <span className="text-[var(--text-muted)] font-medium shrink-0">Category</span>
              <span className="text-[var(--text-primary)] font-semibold text-right">
                {transaction.category_name || 'Uncategorized'}
              </span>
            </div>

            {/* Date */}
            <div className="flex items-center justify-between p-3 gap-3">
              <span className="text-[var(--text-muted)] font-medium shrink-0">Date</span>
              <span className="text-[var(--text-primary)] font-mono text-right">
                {formatDateHuman(transaction.transaction_date)}
              </span>
            </div>

            {/* Payment Method */}
            <div className="flex items-center justify-between p-3 gap-3">
              <span className="text-[var(--text-muted)] font-medium shrink-0">Payment Method</span>
              <Badge
                variant={transaction.payment_method === 'upi' ? 'upi' : transaction.payment_method === 'online' ? 'online' : 'cash'}
                size="sm"
              >
                {transaction.payment_method === 'upi' ? 'UPI' : transaction.payment_method === 'online' ? 'Online' : 'Cash'}
              </Badge>
            </div>

            {/* Necessity (Expense only) */}
            {transaction.necessity && (
              <div className="flex items-center justify-between p-3 gap-3">
                <span className="text-[var(--text-muted)] font-medium shrink-0">Necessity</span>
                <Badge variant={transaction.necessity} size="sm" dot={true}>
                  <span className="capitalize">{transaction.necessity}</span>
                </Badge>
              </div>
            )}

            {/* Created Timestamp */}
            {transaction.created_at && (
              <div className="flex items-center justify-between p-3 gap-3">
                <span className="text-[var(--text-muted)] font-medium shrink-0">Recorded On</span>
                <span className="text-[var(--text-secondary)] text-right font-mono text-[11px]">
                  {formatDateTimeIST(transaction.created_at)}
                </span>
              </div>
            )}

            {/* Last Updated Timestamp */}
            {hasUpdated && (
              <div className="flex items-center justify-between p-3 gap-3">
                <span className="text-[var(--text-muted)] font-medium shrink-0">Last Updated</span>
                <span className="text-[var(--text-secondary)] text-right font-mono text-[11px]">
                  {formatDateTimeIST(transaction.updated_at)}
                </span>
              </div>
            )}

            {/* Transaction ID */}
            <div className="flex items-center justify-between p-3 gap-3">
              <span className="text-[var(--text-muted)] font-medium shrink-0">Transaction ID</span>
              <span
                className="text-[var(--text-muted)] text-[10px] font-mono text-right truncate max-w-[180px]"
                title={transaction.id}
              >
                {transaction.id}
              </span>
            </div>
          </div>

          {/* Private Notes */}
          {transaction.notes && (
            <div className="p-3.5 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-xl space-y-1">
              <span className="text-[11px] font-medium text-[var(--text-muted)] block">
                Private Note
              </span>
              <p className="text-xs text-[var(--text-primary)] whitespace-pre-wrap">
                {transaction.notes}
              </p>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 sm:px-6 pt-3 pb-2 border-t border-[var(--border-hairline)] flex items-center gap-2">
          <button
            type="button"
            onClick={() => onEdit(transaction)}
            className="flex-1 py-2.5 px-3 text-xs font-semibold bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] rounded-lg hover:bg-[var(--action-primary-hover)] transition-colors shadow-xs cursor-pointer flex items-center justify-center gap-1.5"
          >
            <span>✏️</span>
            <span>Edit Transaction</span>
          </button>

          <button
            type="button"
            onClick={() => onDelete(transaction)}
            className="py-2.5 px-3.5 text-xs font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 hover:bg-red-100 dark:hover:bg-red-900/60 border border-red-200 dark:border-red-900/60 rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5"
          >
            <span>🗑️</span>
            <span>Delete</span>
          </button>
        </div>
    </ModalDialog>
  );
}
