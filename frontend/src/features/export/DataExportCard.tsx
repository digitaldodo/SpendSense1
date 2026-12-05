'use client';

import React, { useState } from 'react';
import { generateTransactionsCSV, downloadCSV } from '@/lib/export/csv-export';
import { generateBackupJSON, downloadJSON, type ExportUserMetadata } from '@/lib/export/json-export';
import { fetchAllExportData } from '@/lib/export/export-data';

interface DataExportCardProps {
  user: ExportUserMetadata;
}

export function DataExportCard({ user }: DataExportCardProps) {
  const [isExportingCSV, setIsExportingCSV] = useState(false);
  const [isExportingJSON, setIsExportingJSON] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const getTodayDateString = () => {
    try {
      const now = new Date();
      // Format in Asia/Kolkata
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);
      return parts;
    } catch {
      return new Date().toISOString().split('T')[0];
    }
  };

  const handleExportCSV = async () => {
    if (isExportingCSV || isExportingJSON) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsExportingCSV(true);
    setProgressText('Preparing CSV export...');

    try {
      const { transactions, categories } = await fetchAllExportData((page) => {
        setProgressText(`Fetching records (page ${page})...`);
      });
      setProgressText(`Formatting ${transactions.length} transactions...`);
      const csv = generateTransactionsCSV(transactions, categories);
      const filename = `SpendSense-Transactions-${getTodayDateString()}.csv`;
      downloadCSV(csv, filename);
      setSuccessMessage(
        `Successfully exported ${transactions.length} transaction(s) to ${filename}`
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'CSV export failed';
      setErrorMessage(message);
    } finally {
      setIsExportingCSV(false);
      setProgressText(null);
    }
  };

  const handleExportJSON = async () => {
    if (isExportingCSV || isExportingJSON) return;
    setErrorMessage(null);
    setSuccessMessage(null);
    setIsExportingJSON(true);
    setProgressText('Preparing JSON backup...');

    try {
      const { transactions, categories } = await fetchAllExportData((page) => {
        setProgressText(`Fetching records (page ${page})...`);
      });
      setProgressText(`Formatting JSON data structure...`);
      const json = generateBackupJSON(transactions, categories, user);
      const filename = `SpendSense-Backup-${getTodayDateString()}.json`;
      downloadJSON(json, filename);
      setSuccessMessage(
        `Successfully generated complete data backup (${transactions.length} transactions, ${categories.length} categories) to ${filename}`
      );
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'JSON backup generation failed';
      setErrorMessage(message);
    } finally {
      setIsExportingJSON(false);
      setProgressText(null);
    }
  };

  return (
    <div className="bg-[var(--bg-surface)] border border-[var(--border-hairline)] rounded-xl p-4 sm:p-5 space-y-4">
      <div className="flex items-center gap-3">
        <span className="text-xl">💾</span>
        <div>
          <h3 className="text-xs font-semibold text-[var(--text-primary)]">
            Data Export &amp; Backup
          </h3>
          <p className="text-[11px] text-[var(--text-muted)]">
            Export your entire transaction ledger and category taxonomy for offline analysis or data recovery.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div role="alert" className="text-xs text-[var(--status-error-fg)] bg-[var(--status-error-bg)] border border-[var(--status-error-border)] p-2.5 rounded-lg">
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div role="status" className="text-xs text-[var(--status-success-fg)] bg-[var(--status-success-bg)] border border-[var(--status-success-border)] p-2.5 rounded-lg">
          {successMessage}
        </div>
      )}

      {progressText && (
        <div className="text-xs text-[var(--text-secondary)] font-mono flex items-center gap-2">
          <span className="animate-spin">⏳</span>
          <span>{progressText}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        {/* CSV Export Option */}
        <div className="p-3.5 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-lg space-y-2 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-[var(--text-primary)]">
                CSV Spreadsheet Export
              </h4>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                .csv
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              Human-readable tabular export suitable for Excel, Google Sheets, or Numbers. Includes sanitized formula protection.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={isExportingCSV || isExportingJSON}
            className="w-full mt-2 py-2 px-3 text-xs font-medium border border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] rounded-md transition-colors cursor-pointer disabled:opacity-50 text-center"
          >
            {isExportingCSV ? 'Exporting CSV...' : 'Download CSV'}
          </button>
        </div>

        {/* JSON Export Option */}
        <div className="p-3.5 bg-[var(--bg-surface-subtle)] border border-[var(--border-hairline)] rounded-lg space-y-2 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-[var(--text-primary)]">
                Full JSON Backup
              </h4>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                .json
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              Structured, versioned backup preserving exact integer paise amounts, category relationships, and timestamps.
            </p>
          </div>
          <button
            type="button"
            onClick={handleExportJSON}
            disabled={isExportingCSV || isExportingJSON}
            className="w-full mt-2 py-2 px-3 text-xs font-medium border border-[var(--border-subtle)] text-[var(--text-primary)] hover:bg-[var(--bg-surface)] rounded-md transition-colors cursor-pointer disabled:opacity-50 text-center"
          >
            {isExportingJSON ? 'Generating Backup...' : 'Download JSON'}
          </button>
        </div>
      </div>
    </div>
  );
}
