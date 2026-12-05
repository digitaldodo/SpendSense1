'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { v7 as uuidv7 } from 'uuid';
import {
  type CategoryDTO,
  type TransactionDTO,
  type TransactionType,
  type PaymentMethod,
  type NecessityClass,
  type CreateTransactionResponse,
  type UpdateTransactionResponse,
  parseINRToPaise,
} from '@arth/contracts';
import { fetchCategories } from '@/lib/api-client';
import { getTodayIST, formatDateHuman } from '@/lib/format';
import { getCachedCategories, setCachedCategories } from '@/lib/offline-db';
import { syncEngine } from '@/features/sync/sync-engine';
import { useStandalonePwa } from '@/features/pwa/useStandalonePwa';
import { useBackHandler } from '@/features/navigation';
import { UnsavedChangesDialog } from '@/components/ui/UnsavedChangesDialog';
import { LedgerSelect, ModalDialog } from '@/components/ui/overlay';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import {
  categorizeTransactionHybrid,
  findCategoryCorrection,
  merchantFingerprint,
  recordCategoryCorrection,
  saveAndSyncMerchantRule,
  suggestCategory,
  syncMerchantRulesFromServer,
} from '@/features/categorization';
import { getMessage, localizeEvidence } from '@/lib/i18n/messages';
import { useSpendSenseLocale } from '@/lib/i18n/locale';

interface QuickAddModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (res: CreateTransactionResponse | UpdateTransactionResponse) => void;
  categoryVersion?: number;
  editingTransaction?: TransactionDTO | null;
  userId?: string;
}
interface QuickAddAccount { id: string; name: string; account_type: string; }

export function QuickAddModal({
  isOpen,
  onClose,
  onSuccess,
  categoryVersion = 0,
  editingTransaction = null,
  userId,
}: QuickAddModalProps) {
  const isPwa = useStandalonePwa();
  const isEditMode = Boolean(editingTransaction);
  const { locale } = useSpendSenseLocale(userId);

  const amountInputRef = useRef<HTMLInputElement | null>(null);

  // Stable UUID v7 for creation sessions (retained on retry)
  const [txnId, setTxnId] = useState<string>(() => uuidv7());
  const [type, setType] = useState<TransactionType>(() => editingTransaction?.type ?? 'expense');
  const [amount, setAmount] = useState<string>(() => editingTransaction?.amount_decimal ?? '');
  const [categoryId, setCategoryId] = useState<string>(() => editingTransaction?.category_id ?? '');
  const [transactionDate, setTransactionDate] = useState<string>(
    () => editingTransaction?.transaction_date ?? getTodayIST()
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(() => {
    if (editingTransaction?.payment_method) return editingTransaction.payment_method;
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('arth_last_payment_method');
      if (saved === 'online' || saved === 'cash') return saved;
    }
    return 'online';
  });

  // Explicit necessity tier: in new expense mode, do NOT auto-default; user must explicitly choose
  const [necessity, setNecessity] = useState<NecessityClass | null>(
    () => editingTransaction?.necessity ?? null
  );
  const [description, setDescription] = useState<string>(
    () => editingTransaction?.description ?? ''
  );
  const [notes, setNotes] = useState<string>(() => editingTransaction?.notes ?? '');
  const [showNotes, setShowNotes] = useState<boolean>(() => Boolean(editingTransaction?.notes));
  const [accountId, setAccountId] = useState<string>(() => editingTransaction?.account_id || '');
  const [accounts, setAccounts] = useState<QuickAddAccount[]>([]);

  // Categories state
  const [categories, setCategories] = useState<CategoryDTO[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState<boolean>(false);
  const [showMoreCategories, setShowMoreCategories] = useState<boolean>(false);
  const [correctionSaved, setCorrectionSaved] = useState(false);
  const [savedMerchantCategoryId, setSavedMerchantCategoryId] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      if (active) {
        setCorrectionSaved(false);
        if (userId && description.trim()) {
          const id = await findCategoryCorrection(userId, merchantFingerprint(description));
          if (active) setSavedMerchantCategoryId(id);
        } else {
          setSavedMerchantCategoryId(null);
        }
      }
    })();
    return () => { active = false; };
  }, [description, userId]);
  const categorySuggestion = useMemo(() => {
    const weak = suggestCategory(description, categories, type, savedMerchantCategoryId);
    if (weak && weak.method === 'user_correction') return weak;
    if (!description.trim() || categories.length === 0) return weak;
    let parsedAmountPaise: number | undefined;
    try {
      if (amount.trim()) {
        parsedAmountPaise = Number(parseINRToPaise(amount.trim()));
      }
    } catch {
      parsedAmountPaise = undefined;
    }
    const hybrid = categorizeTransactionHybrid({
      narration: description,
      categories,
      type,
      userId,
      amountPaise: parsedAmountPaise,
      paymentMethod,
    });
    if (hybrid.categoryId) {
      const cat = categories.find((c) => c.id === hybrid.categoryId);
      if (cat && (hybrid.confidence >= 0.58 || !weak)) {
        return {
          category: cat,
          confidence: hybrid.confidence,
          method: hybrid.method === 'user_correction' || hybrid.method === 'user_rule' ? ('user_correction' as const) : ('weak_supervision' as const),
          evidence: hybrid.evidence,
          needsConfirmation: true as const,
        };
      }
    }
    return weak;
  }, [description, categories, type, savedMerchantCategoryId, userId, amount, paymentMethod]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    void fetch('/api/backend/financial/accounts', { cache: 'no-store' })
      .then(async (response) => response.ok ? await response.json() as { accounts?: QuickAddAccount[] } : { accounts: [] })
      .then((data) => { if (active) setAccounts(data.accounts || []); })
      .catch(() => { if (active) setAccounts([]); });
    return () => { active = false; };
  }, [isOpen, userId]);

  // Status & error states
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [consecutiveSuccessToast, setConsecutiveSuccessToast] = useState<string | null>(null);
  const [showUnsavedConfirm, setShowUnsavedConfirm] = useState<boolean>(false);

  // Focus amount input when modal opens or after consecutive entry reset
  useEffect(() => {
    if (isOpen) {
      const t = setTimeout(() => {
        amountInputRef.current?.focus();
      }, 50);
      return () => clearTimeout(t);
    }
  }, [isOpen, txnId]);

  // Populate or reset form whenever modal opens or editingTransaction changes
  useEffect(() => {
    if (!isOpen) return;

    const timer = setTimeout(() => {
      if (editingTransaction) {
        setType(editingTransaction.type);
        setAmount(editingTransaction.amount_decimal);
        setCategoryId(editingTransaction.category_id || '');
        setTransactionDate(editingTransaction.transaction_date);
        setPaymentMethod(editingTransaction.payment_method);
        setNecessity(editingTransaction.necessity || null);
        setDescription(editingTransaction.description || '');
        setNotes(editingTransaction.notes || '');
        setAccountId(editingTransaction.account_id || '');
        setShowNotes(Boolean(editingTransaction.notes));
        setErrorMessage(null);
        setConsecutiveSuccessToast(null);
      } else {
        setTxnId(uuidv7());
        setType('expense');
        setAmount('');
        // Necessity must NOT be preselected for new expenses
        setNecessity(null);
        setDescription('');
        setNotes('');
        setAccountId('');
        setShowNotes(false);
        setErrorMessage(null);
        setConsecutiveSuccessToast(null);
        setTransactionDate(getTodayIST());

        if (typeof window !== 'undefined') {
          const savedMethod = localStorage.getItem('arth_last_payment_method');
          if (savedMethod === 'online' || savedMethod === 'cash') {
            setPaymentMethod(savedMethod);
          }
          const savedCat = localStorage.getItem('arth_last_category_expense');
          if (savedCat) {
            setCategoryId(savedCat);
          }
        }
      }
    }, 0);

    return () => clearTimeout(timer);
  }, [isOpen, editingTransaction]);

  // Load categories asynchronously when transaction type changes
  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;
    const timer = setTimeout(() => {
      if (isMounted) setCategoriesLoading(true);
    }, 0);

    const applyCategories = (cats: CategoryDTO[]) => {
        setCategories(cats);
        setCategoryId((prev) => {
          if (prev && cats.some((c) => c.id === prev)) return prev;
          if (editingTransaction?.type === type && cats.some((c) => c.id === editingTransaction.category_id)) return editingTransaction.category_id || '';
          const saved = typeof window !== 'undefined' ? localStorage.getItem(`arth_last_category_${type}`) : null;
          return saved && cats.some((c) => c.id === saved) ? saved : (cats[0]?.id || '');
        });
        setCategoriesLoading(false);
    };
    if (isPwa && userId) void getCachedCategories(userId).then((cached) => {
      if (isMounted && cached.length) applyCategories(cached.filter((category) => category.type === type));
    });
    fetchCategories({ type })
      .then((res) => {
        if (!isMounted) return;
        const cats = res.categories || [];
        applyCategories(cats);
        if (userId) {
          void setCachedCategories(cats, userId);
          void syncMerchantRulesFromServer(userId, cats);
        }
      })
      .catch(() => {
        if (isMounted) {
          setCategoriesLoading(false);
        }
      });

    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [isOpen, type, categoryVersion, editingTransaction, userId, isPwa]);

  const isFormDirty = useCallback((): boolean => {
    if (editingTransaction) {
      return (
        type !== editingTransaction.type ||
        amount.trim() !== (editingTransaction.amount_decimal || '').trim() ||
        categoryId !== editingTransaction.category_id ||
        transactionDate !== editingTransaction.transaction_date ||
        paymentMethod !== editingTransaction.payment_method ||
        necessity !== (editingTransaction.necessity ?? null) ||
        description.trim() !== (editingTransaction.description || '').trim() ||
        notes.trim() !== (editingTransaction.notes || '').trim()
        || accountId !== (editingTransaction.account_id || '')
      );
    }
    return amount.trim() !== '' || description.trim() !== '' || notes.trim() !== '' || accountId !== '';
  }, [editingTransaction, type, amount, categoryId, transactionDate, paymentMethod, necessity, description, notes, accountId]);

  const handleAttemptClose = useCallback(() => {
    if (isSubmitting) return;
    if (isFormDirty()) {
      setShowUnsavedConfirm(true);
    } else {
      onClose();
    }
  }, [isSubmitting, isFormDirty, onClose]);

  // Intercept Android back gesture / browser back (Priority: modal)
  useBackHandler({
    id: isEditMode ? 'modal-edit-transaction' : 'modal-quick-add',
    priority: 'modal',
    enabled: isOpen,
    onBack: () => {
      if (isSubmitting) return 'prevented';
      if (isFormDirty()) {
        setShowUnsavedConfirm(true);
        return 'prevented';
      }
      onClose();
      return true;
    },
  });

  if (!isOpen) return null;

  const handleTypeChange = (newType: TransactionType) => {
    if (newType === type) return;
    setType(newType);
    setErrorMessage(null);
    if (newType === 'expense') {
      setNecessity(null);
    }
  };

  const handlePaymentMethodChange = (method: PaymentMethod) => {
    setPaymentMethod(method);
    try {
      localStorage.setItem('arth_last_payment_method', method);
    } catch {
      // LocalStorage unavailable in private mode
    }
  };

  const handleCategorySelect = (id: string) => {
    setCategoryId(id);
    setCorrectionSaved(false);
    if (categorySuggestion && categorySuggestion.category.id !== id && userId) {
      void recordCategoryCorrection(userId, merchantFingerprint(description), id).then((saved) => {
        setCorrectionSaved(saved);
        if (saved) setSavedMerchantCategoryId(id);
      });
    }
    try {
      localStorage.setItem(`arth_last_category_${type}`, id);
    } catch {
      // LocalStorage unavailable in private mode
    }
  };

  const rememberMerchantCategory = async () => {
    if (!userId || !categoryId || !description.trim()) return;
    const targetCat = categories.find((c) => c.id === categoryId);
    const saved = await recordCategoryCorrection(userId, merchantFingerprint(description), categoryId);
    if (targetCat) {
      await saveAndSyncMerchantRule(userId, {
        pattern: merchantFingerprint(description) || description.trim(),
        cleanName: description.trim(),
        categoryId: targetCat.id,
        categoryName: targetCat.name,
        transactionType: type,
        necessity: type === 'expense' ? necessity : null,
      });
    }
    setCorrectionSaved(saved);
    if (saved) setSavedMerchantCategoryId(categoryId);
  };

  const executeSave = async (keepOpenForNext: boolean) => {
    setErrorMessage(null);

    // Basic client preflight
    if (!amount.trim()) {
      setErrorMessage('Please enter an amount');
      amountInputRef.current?.focus();
      return;
    }

    try {
      parseINRToPaise(amount.trim());
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Invalid amount format');
      amountInputRef.current?.focus();
      return;
    }

    if (!categoryId) {
      setErrorMessage('Please select a category');
      return;
    }

    // Explicit necessity validation for expenses
    if (type === 'expense' && !necessity) {
      setErrorMessage('Please verify necessity: choose Essential, Optional, or Luxury');
      return;
    }

    if (isSubmittingRef.current || isSubmitting) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (isEditMode && editingTransaction) {
        const response = await syncEngine.updateTransactionLocalFirst(
          editingTransaction.id,
          {
            amount: amount.trim(),
            type,
            category_id: categoryId,
            transaction_date: transactionDate,
            payment_method: paymentMethod,
            necessity: type === 'expense' ? necessity : null,
            description: description.trim() || null,
            notes: notes.trim() || null,
          },
          categories,
          userId || 'default'
        );

        onSuccess(response);
        onClose();
      } else {
        const payload = {
          id: txnId, // Idempotent UUID v7
          amount: amount.trim(),
          type,
          category_id: categoryId,
          transaction_date: transactionDate,
          payment_method: paymentMethod,
          necessity: type === 'expense' ? necessity : null,
          description: description.trim() || null,
          notes: notes.trim() || null,
          ...(accountId ? { account_id: accountId } : {}),
          ingestion_source: 'manual' as const,
          category_verified: true,
          categorization_method: categorySuggestion
            ? categorySuggestion.category.id === categoryId ? categorySuggestion.method : 'user_correction' as const
            : 'manual' as const,
          category_suggestion_confidence: categorySuggestion?.confidence ?? null,
          category_evidence: categorySuggestion ? [...categorySuggestion.evidence] : [],
          category_was_corrected: Boolean(categorySuggestion && categorySuggestion.category.id !== categoryId),
          categorization_model_version: categorySuggestion ? 'spend_hybrid_linear_v2' : null,
        };

        const response = await syncEngine.createTransactionLocalFirst(
          payload,
          categories,
          userId || 'default'
        );

        onSuccess(response);

        if (keepOpenForNext) {
          // Fast consecutive entry: clear amount, reset necessity, generate new UUID v7, refocus amount
          const savedAmt = amount.trim();
          setAmount('');
          setNecessity(null);
          setDescription('');
          setNotes('');
          setAccountId('');
          setShowNotes(false);
          setTxnId(uuidv7());
          setConsecutiveSuccessToast(
            `Recorded ₹${savedAmt} — enter next transaction`
          );
          setTimeout(() => {
            setConsecutiveSuccessToast(null);
          }, 3000);
          amountInputRef.current?.focus();
        } else {
          onClose();
        }
      }
    } catch (err: unknown) {
      setErrorMessage(
        sanitizeUserFacingError(
          err,
          isEditMode
            ? 'Failed to update transaction. Please try again.'
            : 'Failed to record transaction. Please try again.'
        )
      );
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    executeSave(false);
  };

  const topCategories = categories.slice(0, 6);
  const remainingCategories = categories.slice(6);
  const isSelectedInRemaining = remainingCategories.some((c) => c.id === categoryId);

  return (
    <>
      <ModalDialog
        isOpen={isOpen}
        onClose={handleAttemptClose}
        variant="modal"
        size="md"
        ariaLabelledBy="transaction-modal-title"
        closeDisabled={isSubmitting}
        closeOnEscape={!showUnsavedConfirm}
        className="p-5 md:p-6"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-[var(--border-hairline)]">
          <div className="flex items-center gap-2">
            <h2 id="transaction-modal-title" className="text-base font-semibold text-[var(--text-primary)]">
              {isEditMode ? 'Edit Transaction' : 'Record Transaction'}
            </h2>
            {consecutiveSuccessToast && (
              <span className="text-[11px] font-medium text-[var(--status-success-fg)] bg-[var(--status-success-bg)] border border-[var(--status-success-border)] px-2 py-0.5 rounded-sm">
                ✓ {consecutiveSuccessToast}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleAttemptClose}
            disabled={isSubmitting}
            aria-label="Close dialog"
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 rounded-sm text-sm cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Error Notification */}
        {errorMessage && (
          <div role="alert" className="mt-4 p-3 text-xs bg-[var(--status-error-bg)] border border-[var(--status-error-border)] text-[var(--status-error-fg)] rounded-md">
            <span className="font-semibold">Error:</span> {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {/* 1. Transaction Type Toggle (Segmented control) */}
          <div className="grid grid-cols-2 p-1 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-lg text-xs font-medium">
            <button
              type="button"
              onClick={() => handleTypeChange('expense')}
              className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                type === 'expense'
                  ? 'bg-[var(--bg-surface)] text-[var(--expense-fg)] border border-[var(--border-subtle)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Expense
            </button>
            <button
              type="button"
              onClick={() => handleTypeChange('income')}
              className={`py-1.5 rounded-md transition-colors cursor-pointer ${
                type === 'income'
                  ? 'bg-[var(--bg-surface)] text-[var(--income-fg)] border border-[var(--border-subtle)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Income
            </button>
          </div>

          {/* 2. Amount Input (Geist Mono, prominent) */}
          <div>
            <label htmlFor="amount-input" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Amount (INR)
            </label>
            <div className="relative flex items-center border border-[var(--border-subtle)] focus-within:border-[var(--focus-ring)] rounded-lg bg-[var(--bg-canvas)] px-3 py-2">
              <span className="text-xl font-mono text-[var(--text-muted)] mr-2 select-none">₹</span>
              <input
                ref={amountInputRef}
                id="amount-input"
                type="text"
                inputMode="decimal"
                pattern="^[0-9]*[.]?[0-9]{0,2}$"
                placeholder="0.00"
                value={amount}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '' || /^\d*\.?\d{0,2}$/.test(val)) {
                    setAmount(val);
                  }
                }}
                disabled={isSubmitting}
                required
                autoFocus
                className="w-full bg-transparent font-mono text-2xl md:text-3xl text-[var(--text-primary)] tracking-tight focus:outline-hidden"
              />
            </div>
          </div>

          {/* 3. Category Selector (Top 6 chips + More) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-xs font-medium text-[var(--text-secondary)]">{getMessage('category.label', locale)}</span>
              {categoriesLoading && (
                <span className="text-[10px] text-[var(--text-muted)]">{getMessage('category.loading', locale)}</span>
              )}
            </div>

            {categorySuggestion && (
              <div className="mb-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3" aria-live="polite">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-[var(--text-primary)]">
                      {getMessage('category.suggested', locale, { category: categorySuggestion.category.name })}
                    </p>
                    <p className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                      {categorySuggestion.method === 'user_correction'
                        ? getMessage('category.yourCorrection', locale)
                        : getMessage('category.ruleAgreement', locale, { percent: Math.round(categorySuggestion.confidence * 100) })} · {getMessage('category.confirmBeforeSaving', locale)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleCategorySelect(categorySuggestion.category.id)}
                    disabled={isSubmitting}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-50"
                  >
                    {getMessage('category.useSuggestion', locale)}
                  </button>
                </div>
                <ul className="mt-2 space-y-0.5 text-[10px] text-[var(--text-secondary)]">
                  {categorySuggestion.evidence.map((item, index) => (
                    <li key={`${item.source}-${index}`}>{localizeEvidence(item.source, locale)}: {localizeEvidence(item.detail, locale)}</li>
                  ))}
                </ul>
              </div>
            )}

            {userId && description.trim() && categoryId && <div className="mb-2">
              {savedMerchantCategoryId !== categoryId
                ? <button type="button" onClick={() => void rememberMerchantCategory()} className="rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">{getMessage('category.rememberMerchant', locale)}</button>
                : <p className="text-[10px] text-[var(--text-muted)]">{getMessage('category.merchantRuleSaved', locale)}</p>}
              {correctionSaved && <p className="mt-1 text-[10px] text-[var(--income-fg)]">{getMessage('category.correctionSaved', locale)} {getMessage('category.notSharedTraining', locale)}</p>}
            </div>}

            <div className="flex flex-wrap gap-1.5">
              {topCategories.map((cat) => {
                const isSelected = categoryId === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      handleCategorySelect(cat.id);
                      setShowMoreCategories(false);
                    }}
                    disabled={isSubmitting}
                    className={`px-2.5 py-1.5 text-xs rounded-md border transition-all text-left cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] border-[var(--action-primary-bg)] font-medium'
                        : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-subtle)]'
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}

              {remainingCategories.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowMoreCategories(!showMoreCategories)}
                  disabled={isSubmitting}
                  className={`px-2.5 py-1.5 text-xs rounded-md border border-dashed transition-all cursor-pointer ${
                    isSelectedInRemaining || showMoreCategories
                      ? 'border-[var(--text-primary)] text-[var(--text-primary)] font-medium'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                  }`}
                >
                  {isSelectedInRemaining
                    ? categories.find((c) => c.id === categoryId)?.name || 'More...'
                    : showMoreCategories
                    ? 'Less ▲'
                    : `+${remainingCategories.length} More ▼`}
                </button>
              )}
            </div>

            {/* Extended Categories drawer if opened */}
            {showMoreCategories && remainingCategories.length > 0 && (
              <div className="mt-2 p-2 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-lg grid grid-cols-2 gap-1.5">
                {remainingCategories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      handleCategorySelect(cat.id);
                      setShowMoreCategories(false);
                    }}
                    className={`p-1.5 text-xs text-left rounded-md truncate cursor-pointer ${
                      categoryId === cat.id
                        ? 'bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] font-medium'
                        : 'hover:bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 4. Payment Method: Paid using (Expense) vs Received as (Income) */}
          <div>
            <span className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              {type === 'expense' ? 'Paid using' : 'Received as'}
            </span>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <button
                type="button"
                onClick={() => handlePaymentMethodChange('upi')}
                disabled={isSubmitting}
                className={`py-2 px-3 rounded-lg border text-center font-medium transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  paymentMethod === 'upi'
                    ? 'bg-[var(--tag-upi-bg)] text-[var(--tag-upi-fg)] border-[var(--tag-upi-border)] font-semibold ring-1 ring-[var(--tag-upi-dot)]'
                    : 'bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-subtle)]'
                }`}
              >
                UPI
              </button>
              <button
                type="button"
                onClick={() => handlePaymentMethodChange('online')}
                disabled={isSubmitting}
                className={`py-2 px-3 rounded-lg border text-center font-medium transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  paymentMethod === 'online'
                    ? 'bg-[var(--tag-online-bg)] text-[var(--tag-online-fg)] border-[var(--tag-online-border)] font-semibold ring-1 ring-[var(--tag-online-dot)]'
                    : 'bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-subtle)]'
                }`}
              >
                Online
              </button>
              <button
                type="button"
                onClick={() => handlePaymentMethodChange('cash')}
                disabled={isSubmitting}
                className={`py-2 px-3 rounded-lg border text-center font-medium transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  paymentMethod === 'cash'
                    ? 'bg-[var(--tag-cash-bg)] text-[var(--tag-cash-fg)] border-[var(--tag-cash-border)] font-semibold ring-1 ring-[var(--tag-cash-dot)]'
                    : 'bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-subtle)]'
                }`}
              >
                Cash
              </button>
            </div>
          </div>

          {/* 5. Necessity (Expense Only - strictly verified each time, not auto-defaulted) */}
          {type === 'expense' && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  Necessity <span className="text-[var(--status-error-fg)]">*</span>
                </span>
                {!necessity && (
                  <span className="text-[10px] text-[var(--status-warning-fg)] font-medium">
                    Please select tier
                  </span>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-xs font-medium">
                {(['essential', 'optional', 'luxury'] as NecessityClass[]).map((n) => {
                  const isSelected = necessity === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setNecessity(n);
                        setErrorMessage(null);
                      }}
                      disabled={isSubmitting}
                      className={`py-2 px-2 rounded-md border capitalize transition-all cursor-pointer text-center flex items-center justify-center gap-1.5 ${
                        isSelected
                          ? n === 'essential'
                            ? 'bg-[var(--tag-essential-bg)] text-[var(--tag-essential-fg)] border-[var(--tag-essential-border)] font-semibold ring-1 ring-[var(--tag-essential-dot)]'
                            : n === 'optional'
                            ? 'bg-[var(--tag-optional-bg)] text-[var(--tag-optional-fg)] border-[var(--tag-optional-border)] font-semibold ring-1 ring-[var(--tag-optional-dot)]'
                            : 'bg-[var(--tag-luxury-bg)] text-[var(--tag-luxury-fg)] border-[var(--tag-luxury-border)] font-semibold ring-1 ring-[var(--tag-luxury-dot)]'
                          : 'bg-[var(--bg-surface-subtle)] text-[var(--text-secondary)] border-[var(--border-hairline)] hover:border-[var(--border-subtle)]'
                      }`}
                    >
                      {isSelected && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            n === 'essential'
                              ? 'bg-[var(--tag-essential-dot)]'
                              : n === 'optional'
                              ? 'bg-[var(--tag-optional-dot)]'
                              : 'bg-[var(--tag-luxury-dot)]'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      {n}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 6. Optional Name & IST Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label htmlFor="transaction-name-input" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Name <span className="text-[10px] text-[var(--text-muted)] font-normal">(optional)</span>
              </label>
              <input
                id="transaction-name-input"
                type="text"
                maxLength={255}
                placeholder="e.g. Lunch, Grocery"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={isSubmitting}
                className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--focus-ring)] rounded-lg px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-hidden"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="date-input" className="block text-xs font-medium text-[var(--text-secondary)]">
                  Date (IST)
                </label>
                {transactionDate && (
                  <span className="text-[10px] text-[var(--text-muted)] font-mono">
                    {formatDateHuman(transactionDate)}
                  </span>
                )}
              </div>
              <input
                id="date-input"
                type="date"
                value={transactionDate}
                onChange={(e) => setTransactionDate(e.target.value)}
                disabled={isSubmitting}
                required
                className="w-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] focus:border-[var(--focus-ring)] rounded-lg px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-hidden"
              />
            </div>
          </div>

          {!isEditMode && accounts.length > 0 && <div>
            <label htmlFor="transaction-account-input" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Linked account <span className="text-[10px] text-[var(--text-muted)] font-normal">(optional)</span></label>
            <LedgerSelect
              id="transaction-account-input"
              aria-label="Linked account"
              value={accountId}
              onChange={setAccountId}
              disabled={isSubmitting}
              options={[
                { value: '', label: 'No account selected' },
                ...accounts.map((account) => ({
                  value: account.id,
                  label: `${account.name} · ${account.account_type}`,
                })),
              ]}
              className="w-full bg-[var(--bg-canvas)] border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>}

          {/* 7. Collapsed Private Notes */}
          <div>
            {!showNotes ? (
              <button
                type="button"
                onClick={() => setShowNotes(true)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] underline decoration-dotted cursor-pointer"
              >
                + Add private note
              </button>
            ) : (
              <div className="space-y-2 p-3 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-lg">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--text-secondary)]">Private Note</span>
                  <button
                    type="button"
                    onClick={() => setShowNotes(false)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Hide
                  </button>
                </div>
                <div>
                  <textarea
                    maxLength={1000}
                    rows={2}
                    placeholder="Private note..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-md px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:outline-hidden resize-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 8. Action Buttons */}
          <div className="pt-2 flex flex-col sm:flex-row items-center gap-2">
            {!isEditMode && (
              <button
                type="button"
                onClick={() => executeSave(true)}
                disabled={isSubmitting}
                className="w-full sm:w-1/2 py-2.5 text-xs font-semibold border border-[var(--border-subtle)] rounded-lg text-[var(--text-primary)] bg-[var(--bg-surface-subtle)] hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer disabled:opacity-60"
              >
                Save &amp; Add Another
              </button>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className={`w-full ${!isEditMode ? 'sm:w-1/2' : 'w-full'} min-h-[38px] py-2.5 text-xs font-semibold rounded-lg text-white transition-all shadow-xs cursor-pointer flex items-center justify-center gap-2 ${
                type === 'expense'
                  ? 'bg-red-700 hover:bg-red-800'
                  : 'bg-emerald-700 hover:bg-emerald-800'
              } disabled:opacity-60 disabled:cursor-not-allowed`}
            >
              {isSubmitting && (
                <svg className="w-3.5 h-3.5 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
              )}
              <span>
                {isSubmitting
                ? isEditMode
                  ? 'Saving Changes…'
                  : 'Recording...'
                : errorMessage
                ? 'Retry Submission'
                : isEditMode
                ? 'Save Changes'
                : `Record ${type === 'expense' ? 'Expense' : 'Income'}`}
              </span>
            </button>
          </div>
        </form>
      </ModalDialog>

      <UnsavedChangesDialog
        isOpen={showUnsavedConfirm}
        title={isEditMode ? 'Discard changes to transaction?' : 'Discard unsaved transaction?'}
        message={
          isEditMode
            ? 'You have modified this transaction. Are you sure you want to discard your edits?'
            : 'You have entered transaction details. Are you sure you want to discard this entry?'
        }
        onCancel={() => setShowUnsavedConfirm(false)}
        onDiscard={() => {
          setShowUnsavedConfirm(false);
          onClose();
        }}
        onSave={() => {
          setShowUnsavedConfirm(false);
          void executeSave(false);
        }}
        isSaving={isSubmitting}
      />
    </>
  );
}
