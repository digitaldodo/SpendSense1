import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  LandingSpotlight,
  computeSpotlightPosition,
  isFinePointerType,
} from '../src/components/landing/LandingSpotlight';
import { UnauthenticatedHome } from '../src/app/UnauthenticatedHome';

const projectRoot = path.resolve(__dirname, '..');

describe('Landing Page Interactive Flashlight Spotlight', () => {
  test('isFinePointerType accepts mouse and pen pointers and rejects touch/coarse inputs', () => {
    assert.equal(isFinePointerType('mouse'), true);
    assert.equal(isFinePointerType('pen'), true);
    assert.equal(isFinePointerType('touch'), false);
    assert.equal(isFinePointerType(''), false);
    assert.equal(isFinePointerType('unknown'), false);
  });

  test('computeSpotlightPosition calculates hero-relative coordinates and handles scroll/bounds exit', () => {
    const heroRect = { left: 0, top: 72, width: 1440, height: 820 };

    assert.deepEqual(computeSpotlightPosition(450, 272, heroRect), { x: 450, y: 200 });
    assert.deepEqual(computeSpotlightPosition(0, 72, heroRect), { x: 0, y: 0 });
    assert.deepEqual(computeSpotlightPosition(1440, 892, heroRect), { x: 1440, y: 820 });

    // Above hero (e.g., pointer moved into header)
    assert.equal(computeSpotlightPosition(450, 40, heroRect), null);
    // Below hero (e.g., pointer moved into footer)
    assert.equal(computeSpotlightPosition(450, 910, heroRect), null);
    // Scrolled past viewport so hero rect shifted upward above pointer
    const scrolledRect = { left: 0, top: -900, width: 1440, height: 820 };
    assert.equal(computeSpotlightPosition(450, 120, scrolledRect), null);
    // Zero-size container guard
    assert.equal(computeSpotlightPosition(10, 10, { left: 0, top: 0, width: 0, height: 0 }), null);
  });

  test('LandingSpotlight renders inert non-interactive background markup on SSR without React state loops', () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        LandingSpotlight,
        null,
        React.createElement('main', null, 'SpendSense Hero Content')
      )
    );

    assert.ok(markup.includes('data-spotlight-hero=""'));
    assert.ok(markup.includes('data-spotlight-active="false"'));
    assert.ok(markup.includes('data-spotlight-layer=""'));
    assert.ok(markup.includes('aria-hidden="true"'));
    assert.ok(markup.includes('pointer-events-none'));
    assert.ok(markup.includes('SpendSense Hero Content'));

    const homeMarkup = renderToStaticMarkup(React.createElement(UnauthenticatedHome));
    assert.ok(homeMarkup.includes('data-spotlight-hero=""'));
    assert.ok(homeMarkup.includes('Track personal finances with clarity and precision.'));
  });

  test('LandingSpotlight implementation enforces device detection, reduced motion, rAF throttling, and cleanup', () => {
    const src = fs.readFileSync(
      path.join(projectRoot, 'src/components/landing/LandingSpotlight.tsx'),
      'utf8'
    );

    assert.ok(src.includes("'(any-pointer: fine)'"));
    assert.ok(src.includes("'(prefers-reduced-motion: reduce)'"));
    assert.ok(src.includes('requestAnimationFrame'));
    assert.ok(src.includes('cancelAnimationFrame'));
    assert.ok(src.includes('--spotlight-x'));
    assert.ok(src.includes('--spotlight-y'));
    assert.ok(!src.includes('useState('), 'Must avoid React state updates on pointer movement');
    assert.ok(!src.includes('<canvas'), 'Must not use canvas rendering');
  });

  test('Spotlight CSS uses radial gradients, Obsidian/Warm Paper themes, reduced-motion, and mask fallbacks', () => {
    const css = fs.readFileSync(
      path.join(projectRoot, 'src/components/landing/landing-spotlight.css'),
      'utf8'
    );

    assert.ok(css.includes('.landing-spotlight-host'));
    assert.ok(css.includes('.landing-spotlight-layer'));
    assert.ok(css.includes('@media (any-pointer: fine)'));
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(css.includes('radial-gradient('));
    assert.ok(css.includes('@supports ('));
    assert.ok(css.includes('.dark .landing-spotlight-host'));
  });

  test('Spotlight remains strictly scoped to UnauthenticatedHome and absent from app/auth/admin views', () => {
    const scopedAwayFiles = [
      'src/app/login/page.tsx',
      'src/app/login/AuthForm.tsx',
      'src/features/transactions/TransactionAppShell.tsx',
      'src/features/transactions/TransactionLedger.tsx',
      'src/features/dashboard/DashboardPage.tsx',
      'src/features/settings/SettingsView.tsx',
      'src/features/tax/DocumentsTaxCentre.tsx',
    ];

    for (const relPath of scopedAwayFiles) {
      const content = fs.readFileSync(path.join(projectRoot, relPath), 'utf8');
      assert.ok(
        !content.includes('LandingSpotlight'),
        `${relPath} must not import or render LandingSpotlight`
      );
    }
  });
});
