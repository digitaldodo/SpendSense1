import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeAnchoredPosition,
  computePointerPosition,
} from '../src/components/ui/overlay/positioning';
import { ConfirmDialog } from '../src/components/ui/overlay/ConfirmDialog';
import { LedgerSelect } from '../src/components/ui/overlay/LedgerSelect';

const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..');

describe('Unified Overlay Positioning Engine & Architecture', () => {
  test('computeAnchoredPosition places bottom-end below trigger when space is ample', () => {
    const pos = computeAnchoredPosition({
      anchorRect: { left: 900, top: 140, right: 1020, bottom: 178, width: 120, height: 38 },
      floatingSize: { width: 720, height: 420 },
      viewport: { width: 1440, height: 900, offsetLeft: 0, offsetTop: 0 },
      preferredPlacement: 'bottom-end',
      allowSideFallback: true,
    });

    assert.equal(pos.placement, 'bottom-end');
    assert.equal(pos.side, 'bottom');
    assert.equal(pos.top, 186); // 178 + default 8px offset
    assert.equal(pos.left, 300); // 1020 - 720
    assert.ok(pos.left >= 12 && pos.left + 720 <= 1428);
  });

  test('computeAnchoredPosition flips above trigger when bottom space is insufficient', () => {
    const pos = computeAnchoredPosition({
      anchorRect: { left: 820, top: 740, right: 940, bottom: 778, width: 120, height: 38 },
      floatingSize: { width: 700, height: 420 },
      viewport: { width: 1440, height: 820, offsetLeft: 0, offsetTop: 0 },
      preferredPlacement: 'bottom-end',
      allowSideFallback: true,
    });

    assert.equal(pos.side, 'top');
    assert.equal(pos.placement, 'top-end');
    assert.equal(pos.top, 312); // 740 - 8 - 420
    assert.ok(pos.top >= 12);
  });

  test('computeAnchoredPosition shifts horizontally inside viewport and flips alignment near edge', () => {
    // Near left edge with bottom-end: end-aligning would go negative, so should flip to start or clamp >= 12
    const nearLeft = computeAnchoredPosition({
      anchorRect: { left: 24, top: 100, right: 140, bottom: 138, width: 116, height: 38 },
      floatingSize: { width: 680, height: 320 },
      viewport: { width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 },
      preferredPlacement: 'bottom-end',
    });

    assert.equal(nearLeft.placement, 'bottom-start');
    assert.equal(nearLeft.left, 24);

    // Near right edge with bottom-start: should flip to bottom-end and stay within 1280 - 12 padding
    const nearRight = computeAnchoredPosition({
      anchorRect: { left: 1120, top: 100, right: 1256, bottom: 138, width: 136, height: 38 },
      floatingSize: { width: 260, height: 240 },
      viewport: { width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 },
      preferredPlacement: 'bottom-start',
    });

    assert.equal(nearRight.placement, 'bottom-end');
    assert.equal(nearRight.left, 996); // 1256 - 260
    assert.ok(nearRight.left + 260 <= 1268);
  });

  test('computeAnchoredPosition uses side fallback in compact vertical viewports when configured', () => {
    const pos = computeAnchoredPosition({
      anchorRect: { left: 980, top: 240, right: 1110, bottom: 280, width: 130, height: 40 },
      floatingSize: { width: 680, height: 480 },
      viewport: { width: 1440, height: 520, offsetLeft: 0, offsetTop: 0 },
      preferredPlacement: 'bottom-end',
      allowSideFallback: true,
    });

    assert.equal(pos.side, 'left');
    assert.equal(pos.placement, 'left-start');
    assert.ok(pos.left + 680 <= 980);
    assert.ok(pos.top >= 12 && pos.top + 480 <= 508);
  });

  test('computeAnchoredPosition respects visualViewport offsets and narrow screen max constraints', () => {
    const mobile = computeAnchoredPosition({
      anchorRect: { left: 16, top: 80, right: 200, bottom: 116, width: 184, height: 36 },
      floatingSize: { width: 420, height: 300 },
      viewport: { width: 320, height: 568, offsetLeft: 0, offsetTop: 40 },
      preferredPlacement: 'bottom-start',
    });

    assert.equal(mobile.maxWidth, 296); // 320 - 24
    assert.ok(mobile.left >= 12);
    assert.ok(mobile.top >= 40 + 12);
    assert.ok(mobile.top + Math.min(300, mobile.maxHeight) <= 40 + 568 - 12);
  });

  test('computePointerPosition flips and clamps near right and bottom viewport boundaries', () => {
    const clamped = computePointerPosition({
      point: { x: 1410, y: 860 },
      floatingSize: { width: 220, height: 180 },
      viewport: { width: 1440, height: 900, offsetLeft: 0, offsetTop: 0 },
    });

    assert.ok(clamped.left + 220 <= 1428);
    assert.ok(clamped.top + 180 <= 888);
    assert.ok(clamped.left < 1410);
    assert.ok(clamped.top < 860);
  });

  test('Shared primitives render valid closed/open SSR markup cleanly', () => {
    const confirmClosed = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        isOpen: false,
        title: 'Delete',
        message: 'Confirm?',
        onConfirm: () => {},
        onCancel: () => {},
      })
    );
    assert.equal(confirmClosed, '');

    const selectMarkup = renderToStaticMarkup(
      React.createElement(LedgerSelect, {
        value: 'upi',
        onChange: () => {},
        'aria-label': 'Payment Method',
        options: [
          { value: 'upi', label: 'UPI' },
          { value: 'cash', label: 'Cash' },
        ],
      })
    );
    assert.ok(selectMarkup.includes('role="combobox"'));
    assert.ok(selectMarkup.includes('aria-label="Payment Method"'));
    assert.ok(selectMarkup.includes('UPI'));
  });

  test('ExportPdfDialog and callers implement trigger-anchored contextual positioning without screen-center hardcoding', () => {
    const exportSrc = fs.readFileSync(
      path.join(projectRoot, 'src/features/transactions/ExportPdfDialog.tsx'),
      'utf8'
    );
    const ledgerSrc = fs.readFileSync(
      path.join(projectRoot, 'src/features/transactions/TransactionLedger.tsx'),
      'utf8'
    );

    assert.ok(exportSrc.includes('AnchoredOverlay'));
    assert.ok(exportSrc.includes('anchorRef'));
    assert.ok(exportSrc.includes('preferredPlacement="bottom-end"'));
    assert.ok(exportSrc.includes('allowSideFallback'));
    assert.ok(exportSrc.includes('mobilePresentation="sheet"'));
    assert.ok(!exportSrc.includes('top: 50%') && !exportSrc.includes('left: 50%'));
    assert.ok(!exportSrc.includes('left-1/2') && !exportSrc.includes('fixed inset-0'));
    assert.ok(ledgerSrc.includes('ref={exportButtonRef}'));
    assert.ok(ledgerSrc.includes('anchorRef={exportButtonRef}'));
  });

  test('Dashboard, Navigation, Modals, and Actions use shared overlay primitives with zero window.confirm', () => {
    const filesUsingAnchoredOrModal: Array<[string, string[]]> = [
      ['src/features/dashboard/DateRangeSelector.tsx', ['AnchoredOverlay', 'customButtonRef']],
      ['src/features/transactions/TransactionAppShell.tsx', ['AnchoredOverlay', 'useMediaQueryMatch', 'desktopPlanningBtnRef']],
      ['src/features/dashboard/TransferModal.tsx', ['ModalDialog']],
      ['src/features/dashboard/AdjustBalanceModal.tsx', ['ModalDialog']],
      ['src/features/dashboard/ConfigureStartingBalancesModal.tsx', ['ModalDialog']],
      ['src/features/transactions/DeleteTransactionModal.tsx', ['ModalDialog']],
      ['src/features/transactions/TransactionDetailDrawer.tsx', ['ModalDialog', 'variant="drawer"']],
      ['src/features/transactions/QuickAddModal.tsx', ['ModalDialog', 'LedgerSelect']],
      ['src/components/ui/UnsavedChangesDialog.tsx', ['ModalDialog']],
      ['src/features/imports/StatementImportModal.tsx', ['ModalDialog']],
      ['src/features/profile/ChangePasswordModal.tsx', ['ModalDialog']],
      ['src/features/profile/DeleteAccountModal.tsx', ['ModalDialog']],
      ['src/features/people/PeoplePage.tsx', ['ModalDialog']],
      ['src/features/categories/CategoryManager.tsx', ['AnchoredOverlay', 'ModalDialog']],
      ['src/features/imports/StatementImport.tsx', ['ModalDialog', 'LedgerSelect']],
      ['src/features/settings/SettingsView.tsx', ['LedgerSelect']],
      ['src/features/settings/LanguagePreference.tsx', ['LedgerSelect']],
      ['src/features/app-lock/AppLockSettings.tsx', ['LedgerSelect']],
      ['src/features/tax/DocumentsTaxCentre.tsx', ['ConfirmDialog', 'LedgerSelect']],
      ['src/features/imports/FinancialMessageCapture.tsx', ['ConfirmDialog', 'LedgerSelect']],
      ['src/features/sheets/SheetsConnectionCard.tsx', ['ConfirmDialog']],
    ];

    for (const [relPath, tokens] of filesUsingAnchoredOrModal) {
      const content = fs.readFileSync(path.join(projectRoot, relPath), 'utf8');
      for (const token of tokens) {
        assert.ok(content.includes(token), `${relPath} must use ${token}`);
      }
      assert.ok(
        !content.includes('window.confirm('),
        `${relPath} must not use native window.confirm()`
      );
    }

    const sheetsSrc = fs.readFileSync(
      path.join(projectRoot, 'src/features/sheets/SheetsConnectionCard.tsx'),
      'utf8'
    );
    assert.ok(!/\bconfirm\(/.test(sheetsSrc), 'SheetsConnectionCard must not call native confirm()');

    const adminAccessSrc = fs.readFileSync(
      path.join(repoRoot, 'admin/src/components/AccessControlClient.tsx'),
      'utf8'
    );
    assert.ok(adminAccessSrc.includes('role="dialog"'));
    assert.ok(adminAccessSrc.includes('aria-modal="true"'));
    assert.ok(adminAccessSrc.includes("event.key === 'Escape'"));
  });
});
