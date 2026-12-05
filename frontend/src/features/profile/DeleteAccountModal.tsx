'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { sanitizeUserFacingError } from '@/lib/error-utils';
import { ModalDialog } from '@/components/ui/overlay';
import {
  maskEmailAddress,
  type AccountDeletionCapabilities,
  type DeletionVerificationMethod,
} from '@/lib/account-deletion/types';
import { clearCachedPwaUserContext, clearUserOfflineData } from '@/lib/offline-db';
import { syncEngine } from '@/features/sync/sync-engine';
import { authEvents } from '@/features/auth/auth-events';
import type { PasswordStatus } from '@/lib/auth/password-status';

type DeletionModalStep =
  | 'warning'
  | 'verify'
  | 'otp'
  | 'confirm'
  | 'deleting'
  | 'success'
  | 'error';

export interface DeleteAccountInitialState {
  step?: 'verify' | 'confirm';
  challengeId?: string | null;
  verifiedMethod?: DeletionVerificationMethod | null;
  error?: string | null;
}

interface DeleteAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId?: string;
  userEmail?: string;
  providers?: string[];
  passwordStatus?: PasswordStatus;
  initialState?: DeleteAccountInitialState | null;
}

function methodLabel(method: DeletionVerificationMethod | null): string {
  if (method === 'google_oauth') return 'Google account verification';
  if (method === 'email_otp') return 'Verified email OTP';
  if (method === 'password') return 'Account password';
  return 'Identity verification';
}

export function DeleteAccountModal({
  isOpen,
  onClose,
  userId,
  userEmail,
  providers = [],
  passwordStatus = 'unknown',
  initialState = null,
}: DeleteAccountModalProps) {
  const router = useRouter();
  const [step, setStep] = useState<DeletionModalStep>(initialState?.step || 'warning');
  const [capabilities, setCapabilities] = useState<AccountDeletionCapabilities | null>(null);
  const [loadingCapabilities, setLoadingCapabilities] = useState(false);

  const [challengeId, setChallengeId] = useState<string | null>(initialState?.challengeId || null);
  const [verifiedMethod, setVerifiedMethod] = useState<DeletionVerificationMethod | null>(
    initialState?.verifiedMethod || null
  );

  const [otpCode, setOtpCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [resendSecondsLeft, setResendSecondsLeft] = useState(0);

  const [busyAction, setBusyAction] = useState<DeletionVerificationMethod | 'verify_code' | null>(null);
  const [error, setError] = useState<string | null>(initialState?.error || null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const fallbackHasGoogle = providers.includes('google');
  const fallbackHasPassword = passwordStatus === 'configured' || (passwordStatus !== 'not_configured' && providers.includes('email'));
  const fallbackHasEmail = Boolean(userEmail);

  const effectiveMaskedEmail = capabilities?.maskedEmail || maskEmailAddress(userEmail);
  const hasGoogle = capabilities ? capabilities.hasGoogleIdentity : fallbackHasGoogle;
  const hasPassword = capabilities ? capabilities.hasPassword : fallbackHasPassword;
  const hasVerifiedEmail = capabilities ? capabilities.hasVerifiedEmail : fallbackHasEmail;
  const hasAnyMethod = capabilities ? capabilities.hasVerifiedMethod : (hasGoogle || hasPassword || hasVerifiedEmail);

  const isDeleteConfirmed = confirmation.trim() === 'DELETE';

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const load = async () => {
      setLoadingCapabilities(true);
      try {
        const res = await fetch('/api/account/deletion/capabilities', { cache: 'no-store' });
        const payload = (await res.json().catch(() => null)) as { capabilities?: AccountDeletionCapabilities } | null;
        if (!cancelled && res.ok && payload?.capabilities) {
          setCapabilities(payload.capabilities);
        }
      } catch {
        // Fallback props stay active
      } finally {
        if (!cancelled) setLoadingCapabilities(false);
      }
    };
    void load();

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (resendSecondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setResendSecondsLeft((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSecondsLeft]);

  if (!isOpen) return null;

  const isLocked = step === 'deleting' || step === 'success';

  const handleClose = () => {
    if (isLocked) return;
    onClose();
  };

  const handleStartGoogleReauth = async () => {
    setError(null);
    setBusyAction('google_oauth');
    try {
      const res = await fetch('/api/account/deletion/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'google_oauth',
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        authorizeUrl?: string;
        error?: string;
      };
      if (!res.ok || !data.authorizeUrl) {
        setError(data.error || 'Unable to start Google reauthentication right now.');
        setBusyAction(null);
        return;
      }
      window.location.href = data.authorizeUrl;
    } catch (err) {
      setError(sanitizeUserFacingError(err, 'Unable to reach authentication server.'));
      setBusyAction(null);
    }
  };

  const handleSendOtp = async () => {
    setError(null);
    setBusyAction('email_otp');
    try {
      const res = await fetch('/api/account/deletion/challenge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'email_otp' }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        challengeId?: string;
        retryAfterSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.challengeId) {
        if (data.retryAfterSeconds && data.retryAfterSeconds > 0) {
          setResendSecondsLeft(data.retryAfterSeconds);
        }
        setError(data.error || 'Could not send verification code. Try again or use Google verification.');
        return;
      }
      setChallengeId(data.challengeId);
      setOtpCode('');
      setResendSecondsLeft(60);
      setStep('otp');
    } catch (err) {
      setError(sanitizeUserFacingError(err, 'Could not send verification code.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusyAction('verify_code');
    try {
      const res = await fetch('/api/account/deletion/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'email_otp',
          challengeId,
          code: otpCode.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        verified?: boolean;
        challengeId?: string;
        error?: string;
      };
      if (!res.ok || !data.verified || !data.challengeId) {
        setError(data.error || 'Verification failed. Check the code and try again.');
        return;
      }
      setChallengeId(data.challengeId);
      setVerifiedMethod('email_otp');
      setOtpCode('');
      setStep('confirm');
    } catch (err) {
      setError(sanitizeUserFacingError(err, 'Unable to verify code. Please try again.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusyAction('password');
    try {
      const res = await fetch('/api/account/deletion/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method: 'password',
          password,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        verified?: boolean;
        challengeId?: string;
        error?: string;
      };
      if (!res.ok || !data.verified || !data.challengeId) {
        setError(data.error || 'Incorrect password. Account deletion aborted.');
        return;
      }
      setChallengeId(data.challengeId);
      setVerifiedMethod('password');
      setPassword('');
      setStep('confirm');
    } catch (err) {
      setError(sanitizeUserFacingError(err, 'Password verification failed. Please try again.'));
    } finally {
      setBusyAction(null);
    }
  };

  const performClientDeletionCleanup = async () => {
    syncEngine.setUserId(null);
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        navigator.serviceWorker.controller?.postMessage({ type: 'PWA_SIGNED_OUT' });
      } catch {
        // Best effort
      }
    }
    try {
      await clearCachedPwaUserContext();
      if (userId) {
        await clearUserOfflineData(userId);
      }
    } catch {
      // Best effort
    }
    try {
      authEvents.broadcast({ type: 'LOGOUT', timestamp: Date.now() });
    } catch {
      // Best effort
    }
  };

  const handleFinalConfirmDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDeleteConfirmed) {
      setError('Type DELETE in capital letters to confirm.');
      return;
    }
    if (!challengeId) {
      setError('Identity verification is missing or expired. Please re-verify.');
      setStep('verify');
      return;
    }

    setError(null);
    setStep('deleting');

    try {
      const res = await fetch('/api/account/deletion/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmation: confirmation.trim(),
          challengeId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        message?: string;
        redirectUrl?: string;
        error?: string;
      };

      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to delete your account cleanly. Your session remains active.');
        setStep('error');
        return;
      }

      await performClientDeletionCleanup();
      setSuccessMessage(
        data.message ||
          'Your SpendSense account and all associated financial records have been permanently deleted.'
      );
      setStep('success');

      const target = data.redirectUrl || '/login?message=account_deleted';
      window.setTimeout(() => {
        router.push(target);
        router.refresh();
      }, 1200);
    } catch (err) {
      setError(
        sanitizeUserFacingError(
          err,
          'Network interruption during account deletion. Your session remains active so you can retry.'
        )
      );
      setStep('error');
    }
  };

  return (
    <ModalDialog
      isOpen={isOpen}
      onClose={handleClose}
      variant="dialog"
      size="md"
      ariaLabelledBy="delete-modal-title"
      closeDisabled={isLocked}
      closeOnBackdrop={false}
      className="p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex items-center justify-center w-8 h-8 rounded-full bg-[var(--status-error-bg)] border border-[var(--status-error-border)] text-[var(--status-error-fg)] font-bold text-sm shrink-0">
            {step === 'success' ? '✓' : '⚠'}
          </span>
          <div>
            <h2
              id="delete-modal-title"
              className="text-sm sm:text-base font-bold text-[var(--text-primary)]"
            >
              {step === 'success' ? 'Account Deleted' : 'Delete Account'}
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              {step === 'warning' && 'Step 1 of 3 — Review permanent data removal'}
              {step === 'verify' && 'Step 2 of 3 — Verify account ownership'}
              {step === 'otp' && 'Step 2 of 3 — Enter email verification code'}
              {step === 'confirm' && 'Step 3 of 3 — Final irreversible confirmation'}
              {step === 'deleting' && 'Deleting account and uploaded records…'}
              {step === 'success' && 'Account cleanup complete'}
              {step === 'error' && 'Deletion did not complete'}
            </p>
          </div>
        </div>
        {!isLocked && (
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close dialog"
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors p-1 rounded-md cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 text-xs rounded-md bg-[var(--status-error-bg)] border border-[var(--status-error-border)] text-[var(--status-error-fg)] font-medium leading-relaxed"
        >
          {error}
        </div>
      )}

      {/* STAGE 1: Deletion Warning */}
      {step === 'warning' && (
        <div className="space-y-4">
          <div className="p-3.5 text-xs rounded-lg bg-[var(--danger-surface-bg)] border border-[var(--status-error-border)] space-y-2">
            <div className="font-semibold text-[var(--status-error-fg)]">
              This operation is permanent and cannot be undone.
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
              Deleting{' '}
              {effectiveMaskedEmail ? (
                <strong className="font-mono text-[var(--text-primary)]">{effectiveMaskedEmail}</strong>
              ) : (
                'your account'
              )}{' '}
              permanently removes:
            </p>
            <ul className="list-disc pl-4 text-[11px] text-[var(--text-secondary)] space-y-1">
              <li>All transactions, account balances, categories, and merchant rules</li>
              <li>People ledger balances, settlements, and statement import history</li>
              <li>Uploaded private documents, tax profiles, extracted fields, and sync links</li>
              <li>Your SpendSense profile, username, and authentication credentials</li>
            </ul>
          </div>

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-subtle)] rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('verify');
              }}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--danger-solid-bg)] hover:bg-[var(--danger-solid-hover)] text-[var(--danger-solid-fg)] transition-colors cursor-pointer"
            >
              Continue
            </button>
          </div>
        </div>
      )}

      {/* STAGE 2: Verify Account Ownership */}
      {step === 'verify' && (
        <div className="space-y-4">
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Confirm ownership of{' '}
            {effectiveMaskedEmail ? (
              <strong className="font-mono text-[var(--text-primary)]">{effectiveMaskedEmail}</strong>
            ) : (
              'this account'
            )}{' '}
            before proceeding to final deletion confirmation.
          </p>

          {loadingCapabilities && !capabilities ? (
            <div className="p-4 text-xs text-[var(--text-muted)] border border-[var(--border-hairline)] rounded-lg">
              Checking available verification methods…
            </div>
          ) : !hasAnyMethod ? (
            <div className="p-3.5 text-xs rounded-lg bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] text-[var(--status-warning-fg)] space-y-1.5">
              <div className="font-semibold">Verification method unavailable</div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                {capabilities?.recoveryMessage ||
                  'This session has no verified Google identity, email, or password configured. Sign in or recover your verified account first.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Google OAuth Reauthentication */}
              {hasGoogle && (
                <div className="p-3.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Option A — Reauthenticate with Google
                    </span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-secondary)]">
                      Recommended
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Opens Google&apos;s official account chooser. Selecting a different Google account cancels deletion safely and keeps your current session signed in.
                  </p>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleStartGoogleReauth()}
                    className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === 'google_oauth'
                      ? 'Opening Google verification…'
                      : 'Verify with Google'}
                  </button>
                </div>
              )}

              {/* Verified-Email OTP */}
              {hasVerifiedEmail && effectiveMaskedEmail && (
                <div className="p-3.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {hasGoogle ? 'Option B — Verify via Email OTP' : 'Verify via Email OTP'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    Send a single-use verification code to <strong className="font-mono text-[var(--text-primary)]">{effectiveMaskedEmail}</strong>. Valid for 10 minutes.
                  </p>
                  <button
                    type="button"
                    disabled={busyAction !== null || resendSecondsLeft > 0}
                    onClick={() => void handleSendOtp()}
                    className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === 'email_otp'
                      ? 'Sending verification code…'
                      : resendSecondsLeft > 0
                        ? `Wait ${resendSecondsLeft}s to send code`
                        : 'Send verification code'}
                  </button>
                </div>
              )}

              {/* Password verification (only when account actually has a password) */}
              {hasPassword && (
                <form
                  onSubmit={handleVerifyPassword}
                  className="p-3.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] space-y-2.5"
                >
                  <label
                    htmlFor="delete-verify-password"
                    className="block text-xs font-semibold text-[var(--text-primary)]"
                  >
                    Verify with Current Password
                  </label>
                  <input
                    id="delete-verify-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busyAction !== null}
                    placeholder="Enter your SpendSense password"
                    className="w-full px-3 py-2 text-xs rounded-md border border-[var(--input-border)] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--input-placeholder)] focus:outline-hidden focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/20"
                  />
                  <button
                    type="submit"
                    disabled={!password || busyAction !== null}
                    className="w-full min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-md bg-[var(--action-primary-bg)] hover:bg-[var(--action-primary-hover)] text-[var(--action-primary-fg)] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {busyAction === 'password' ? 'Verifying password…' : 'Verify Password'}
                  </button>
                </form>
              )}
            </div>
          )}

          <div className="pt-1 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('warning');
              }}
              className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              ← Back
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* STAGE 2B: Email OTP Entry */}
      {step === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="p-3 rounded-lg bg-[var(--status-info-bg)] border border-[var(--status-info-border)] text-xs space-y-1">
            <div className="font-semibold text-[var(--status-info-fg)]">
              Verification method: Verified email OTP
            </div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              Enter the numeric verification code sent to{' '}
              <strong className="font-mono text-[var(--text-primary)]">{effectiveMaskedEmail}</strong>.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="delete-otp-code"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              One-Time Verification Code
            </label>
            <input
              id="delete-otp-code"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value.replace(/[^\d]/g, '').slice(0, 8))}
              disabled={busyAction !== null}
              placeholder="Enter 6-digit code"
              className="w-full px-3 py-2 text-sm font-mono tracking-widest rounded-md border border-[var(--input-border)] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--input-placeholder)] focus:outline-hidden focus:border-[var(--focus-ring)] focus:ring-2 focus:ring-[var(--focus-ring)]/20"
            />
            <div className="flex items-center justify-between pt-1 text-[11px]">
              <button
                type="button"
                disabled={resendSecondsLeft > 0 || busyAction !== null}
                onClick={() => void handleSendOtp()}
                className="font-medium text-[var(--text-primary)] underline underline-offset-2 disabled:no-underline disabled:text-[var(--text-muted)] cursor-pointer disabled:cursor-not-allowed"
              >
                {resendSecondsLeft > 0
                  ? `Resend code in ${resendSecondsLeft}s`
                  : 'Resend verification code'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => {
                  setError(null);
                  setStep('verify');
                }}
                className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Use another method
              </button>
            </div>
          </div>

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={otpCode.trim().length < 6 || busyAction !== null}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--action-primary-bg)] hover:bg-[var(--action-primary-hover)] text-[var(--action-primary-fg)] transition-colors cursor-pointer disabled:opacity-50"
            >
              {busyAction === 'verify_code' ? 'Verifying code…' : 'Verify Code'}
            </button>
          </div>
        </form>
      )}

      {/* STAGE 3: Final Irreversible Confirmation */}
      {step === 'confirm' && (
        <form onSubmit={handleFinalConfirmDeletion} className="space-y-4">
          <div className="p-3 rounded-lg bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-xs flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--status-success-fg)]">
              ✓ Ownership verified
            </span>
            <span className="text-[11px] text-[var(--text-secondary)]">
              {methodLabel(verifiedMethod)}
            </span>
          </div>

          <div className="p-3 text-xs rounded-lg bg-[var(--danger-surface-bg)] border border-[var(--status-error-border)] text-[var(--status-error-fg)] space-y-1">
            <div className="font-semibold">Final confirmation required</div>
            <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
              Account{' '}
              <strong className="font-mono text-[var(--text-primary)]">
                {userEmail || effectiveMaskedEmail || 'selected'}
              </strong>{' '}
              and all associated financial records and documents will be permanently removed immediately.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="delete-confirmation"
              className="block text-xs font-semibold text-[var(--text-primary)]"
            >
              Type <span className="font-mono text-[var(--status-error-fg)]">DELETE</span> to confirm
            </label>
            <input
              id="delete-confirmation"
              type="text"
              autoComplete="off"
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              placeholder="DELETE"
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-[var(--input-border)] bg-[var(--input-bg)] text-[var(--text-primary)] placeholder:text-[var(--input-placeholder)] focus:outline-hidden focus:border-[var(--status-error-fg)] focus:ring-2 focus:ring-[var(--status-error-fg)]/20"
            />
          </div>

          <div className="pt-1 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isDeleteConfirmed}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--danger-solid-bg)] hover:bg-[var(--danger-solid-hover)] disabled:opacity-45 disabled:hover:bg-[var(--danger-solid-bg)] text-[var(--danger-solid-fg)] transition-all shadow-xs cursor-pointer disabled:cursor-not-allowed"
            >
              Permanently Delete Account
            </button>
          </div>
        </form>
      )}

      {/* STAGE 4: Deletion In Progress */}
      {step === 'deleting' && (
        <div className="py-6 flex flex-col items-center text-center space-y-3">
          <div className="w-7 h-7 border-2 border-[var(--status-error-fg)]/30 border-t-[var(--status-error-fg)] rounded-full animate-spin" />
          <p className="text-xs font-semibold text-[var(--text-primary)]">
            Permanently purging your documents, financial records, and SpendSense account…
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            Do not close this window until cleanup finishes.
          </p>
        </div>
      )}

      {/* STAGE 5: Successful Deletion */}
      {step === 'success' && (
        <div className="space-y-4">
          <div className="p-3.5 rounded-lg bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-xs text-[var(--status-success-fg)] space-y-1">
            <div className="font-semibold">Account permanently deleted</div>
            <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              {successMessage}
            </p>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                router.push('/login?message=account_deleted');
                router.refresh();
              }}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
            >
              Continue to Sign In
            </button>
          </div>
        </div>
      )}

      {/* STAGE 6: Failed Deletion */}
      {step === 'error' && (
        <div className="space-y-4">
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Your active session was preserved. You can retry verification and account deletion, or cancel to keep your account.
          </p>
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleClose}
              className="px-3.5 py-2 text-xs font-medium border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setConfirmation('');
                setChallengeId(null);
                setVerifiedMethod(null);
                setStep('verify');
              }}
              className="px-4 py-2 text-xs font-semibold rounded-md bg-[var(--action-primary-bg)] text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-hover)] cursor-pointer"
            >
              Try Verification Again
            </button>
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
