#!/usr/bin/env node
/**
 * SpendSense — Local Environment Bundle Setup & Validator
 *
 * Distributes variables from `.env.team.local` (or `.env.example` fallback) into
 * package-specific environment files without overwriting existing credentials:
 *   - frontend/.env.local  (Next.js @arth/frontend)
 *   - backend/.env         (Fastify @arth/backend via `tsx --env-file-if-exists=.env`)
 *   - admin/.env.local     (Next.js @arth/admin)
 *   - supabase/.env.local  (Supabase Edge Functions)
 *
 * Usage:
 *   node scripts/setup-local-env.mjs           # Sync missing files/keys and validate
 *   node scripts/setup-local-env.mjs --check     # Validate only (no file writes)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const CHECK_ONLY = process.argv.includes('--check');

const FORBIDDEN_NEXT_PUBLIC_SECRETS = [
  'SERVICE_ROLE',
  'SERVICE_KEY',
  'SECRET_KEY',
  'JWT_SECRET',
  'CRON_SECRET',
  'RESEND_API_KEY',
  'PRIVATE_KEY',
  'GITHUB_TOKEN',
  'KEYSTORE_PASSWORD',
  'KEY_PASSWORD',
];

const PACKAGE_TARGETS = [
  {
    name: '@arth/frontend',
    targetRel: 'frontend/.env.local',
    templateRel: 'frontend/.env.example',
    required: ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'],
    recommendedDev: ['NEXT_PUBLIC_APP_URL', 'INTERNAL_API_URL', 'NEXT_PUBLIC_API_URL'],
    conditionalSecrets: ['SUPABASE_SERVICE_ROLE_KEY', 'CRON_SECRET', 'RESEND_API_KEY', 'GITHUB_TOKEN'],
    keys: [
      'NEXT_PUBLIC_APP_URL',
      'NEXT_PUBLIC_SUPABASE_URL',
      'NEXT_PUBLIC_SUPABASE_ANON_KEY',
      'NEXT_PUBLIC_API_URL',
      'INTERNAL_API_URL',
      'NODE_ENV',
      'SUPABASE_SERVICE_ROLE_KEY',
      'CRON_SECRET',
      'RESEND_API_KEY',
      'EMAIL_FROM',
      'GITHUB_REPOSITORY',
      'GITHUB_TOKEN',
      'ANDROID_RELEASE_CERT_SHA256',
    ],
  },
  {
    name: '@arth/backend',
    targetRel: 'backend/.env',
    templateRel: 'backend/.env.example',
    required: ['SUPABASE_URL', 'SUPABASE_ANON_KEY'],
    recommendedDev: ['PORT', 'HOST', 'NODE_ENV', 'CORS_ORIGIN', 'JWT_AUDIENCE', 'ADMIN_APP_URL'],
    conditionalSecrets: ['SUPABASE_JWT_SECRET', 'SUPABASE_SERVICE_ROLE_KEY', 'ADMIN_JWT_SECRET', 'RESEND_API_KEY'],
    keys: [
      'PORT',
      'HOST',
      'NODE_ENV',
      'CORS_ORIGIN',
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_JWT_SECRET',
      'JWT_AUDIENCE',
      'SUPABASE_SERVICE_ROLE_KEY',
      'ADMIN_JWT_SECRET',
      'ADMIN_APP_URL',
      'RESEND_API_KEY',
      'ADMIN_MAIL_FROM',
      'GITHUB_REPOSITORY',
      'GITHUB_TOKEN',
    ],
  },
  {
    name: '@arth/admin',
    targetRel: 'admin/.env.local',
    templateRel: 'admin/.env.example',
    required: [],
    recommendedDev: ['ADMIN_BACKEND_URL', 'NEXT_PUBLIC_ADMIN_PORTAL_NAME', 'NODE_ENV'],
    conditionalSecrets: [],
    keys: ['ADMIN_BACKEND_URL', 'NEXT_PUBLIC_ADMIN_PORTAL_NAME', 'NODE_ENV'],
  },
  {
    name: 'supabase/functions',
    targetRel: 'supabase/.env.local',
    templateRel: 'supabase/.env.example',
    required: [],
    recommendedDev: ['ENVIRONMENT', 'APP_URL'],
    conditionalSecrets: ['CRON_SECRET'],
    keys: ['ENVIRONMENT', 'APP_URL', 'CRON_SECRET'],
  },
];

function parseEnvMap(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    map.set(key, val);
  }
  return map;
}

function isPlaceholderOrEmpty(value) {
  if (!value || !value.trim()) return true;
  const v = value.trim();
  return (
    v.startsWith('<') ||
    v.includes('your-project-ref') ||
    v.includes('your-dev-') ||
    v.includes('PASTE_') ||
    v === 'eyJhbGciOi...'
  );
}

function formatEnvValue(val) {
  if (!val) return '';
  if (/[\s#"'`]/.test(val)) {
    return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return val;
}

function syncTargetFile(target, teamSourceMap) {
  const targetAbs = path.join(REPO_ROOT, target.targetRel);
  const templateAbs = path.join(REPO_ROOT, target.templateRel);
  const existingMap = parseEnvMap(targetAbs);
  const templateMap = parseEnvMap(templateAbs);

  // Use team source value if non-empty, otherwise keep existing, otherwise template default
  const merged = new Map();
  for (const key of target.keys) {
    const existingVal = existingMap.get(key);
    const teamVal = teamSourceMap.get(key);
    const templateVal = templateMap.get(key);

    if (!isPlaceholderOrEmpty(existingVal)) {
      merged.set(key, existingVal);
    } else if (!isPlaceholderOrEmpty(teamVal)) {
      merged.set(key, teamVal);
    } else if (!isPlaceholderOrEmpty(templateVal)) {
      merged.set(key, templateVal);
    } else {
      merged.set(key, '');
    }
  }

  // Preserve any extra keys already placed by the developer in the target file
  for (const [key, val] of existingMap.entries()) {
    if (!merged.has(key)) {
      merged.set(key, val);
    }
  }

  if (CHECK_ONLY) {
    return { action: fs.existsSync(targetAbs) ? 'checked' : 'missing', map: existingMap };
  }

  if (!fs.existsSync(targetAbs)) {
    const templateLines = fs.existsSync(templateAbs)
      ? fs.readFileSync(templateAbs, 'utf8').split(/\r?\n/)
      : [];
    const writtenKeys = new Set();
    const outLines = [];

    for (const line of templateLines) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          const key = trimmed.slice(0, eq).trim();
          if (merged.has(key)) {
            outLines.push(`${key}=${formatEnvValue(merged.get(key))}`);
            writtenKeys.add(key);
            continue;
          }
        }
      }
      outLines.push(line);
    }

    for (const [key, val] of merged.entries()) {
      if (!writtenKeys.has(key)) {
        outLines.push(`${key}=${formatEnvValue(val)}`);
      }
    }

    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.writeFileSync(targetAbs, `${outLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
    return { action: 'created', map: merged };
  }

  // Update only missing/empty keys in existing file without touching populated lines
  const currentLines = fs.readFileSync(targetAbs, 'utf8').split(/\r?\n/);
  const updatedLines = [];
  const seenKeys = new Set();
  let modified = false;

  for (const line of currentLines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const eq = trimmed.indexOf('=');
      if (eq > 0) {
        const key = trimmed.slice(0, eq).trim();
        seenKeys.add(key);
        const existingVal = existingMap.get(key);
        const mergedVal = merged.get(key);
        if (isPlaceholderOrEmpty(existingVal) && !isPlaceholderOrEmpty(mergedVal)) {
          updatedLines.push(`${key}=${formatEnvValue(mergedVal)}`);
          modified = true;
          continue;
        }
      }
    }
    updatedLines.push(line);
  }

  for (const key of target.keys) {
    if (!seenKeys.has(key) && !isPlaceholderOrEmpty(merged.get(key))) {
      updatedLines.push(`${key}=${formatEnvValue(merged.get(key))}`);
      modified = true;
    }
  }

  if (modified) {
    fs.writeFileSync(targetAbs, `${updatedLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  }
  return { action: modified ? 'updated' : 'preserved', map: parseEnvMap(targetAbs) };
}

function main() {
  const teamLocalPath = path.join(REPO_ROOT, '.env.team.local');
  const rootExamplePath = path.join(REPO_ROOT, '.env.example');
  const sourcePath = fs.existsSync(teamLocalPath) ? teamLocalPath : rootExamplePath;
  const teamSourceMap = parseEnvMap(sourcePath);

  console.log(`SpendSense Local Env ${CHECK_ONLY ? 'Validation' : 'Setup'}`);
  console.log(`Source bundle: ${path.relative(REPO_ROOT, sourcePath)}`);
  console.log('');

  let hasSecurityViolation = false;
  const missingRequired = [];
  const missingConditional = [];

  for (const target of PACKAGE_TARGETS) {
    const { action, map } = syncTargetFile(target, teamSourceMap);
    console.log(`[${target.name}] ${target.targetRel} (${action})`);

    for (const key of map.keys()) {
      if (key.startsWith('NEXT_PUBLIC_') && FORBIDDEN_NEXT_PUBLIC_SECRETS.some((s) => key.includes(s))) {
        console.log(`  ERROR: Forbidden secret pattern in public variable: ${key}`);
        hasSecurityViolation = true;
      }
    }

    for (const key of target.required) {
      const val = map.get(key);
      if (isPlaceholderOrEmpty(val)) {
        console.log(`  MISSING (required): ${key}`);
        missingRequired.push(`${target.targetRel}:${key}`);
      } else {
        console.log(`  OK (required):      ${key}`);
      }
    }

    for (const key of target.recommendedDev) {
      const val = map.get(key);
      console.log(`  ${isPlaceholderOrEmpty(val) ? 'UNSET (dev default)' : 'OK (dev)'}:          ${key}`);
    }

    for (const key of target.conditionalSecrets) {
      const val = map.get(key);
      if (isPlaceholderOrEmpty(val)) {
        console.log(`  UNSET (secret/opt): ${key}`);
        missingConditional.push(`${target.targetRel}:${key}`);
      } else {
        console.log(`  OK (secret):        ${key}`);
      }
    }

    if (target.name === '@arth/frontend') {
      const appUrl = map.get('NEXT_PUBLIC_APP_URL') || '';
      if (appUrl && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(appUrl)) {
        console.log(`  WARN: NEXT_PUBLIC_APP_URL is not a local callback URL (current: ${appUrl})`);
      } else {
        console.log(`  OK (OAuth callback): ${appUrl || 'http://localhost:3000'}/auth/callback`);
      }
    }
    console.log('');
  }

  // Check Supabase CLI link safety
  const linkedRefPath = path.join(REPO_ROOT, 'supabase/.temp/project-ref');
  if (fs.existsSync(linkedRefPath)) {
    const ref = fs.readFileSync(linkedRefPath, 'utf8').trim();
    if (ref === 'fbmmkqdwkayrrsodueqd') {
      console.log('WARNING: supabase/.temp/project-ref is linked to hosted project "fbmmkqdwkayrrsodueqd" (used in production).');
      console.log('         Do NOT run `supabase db push` or destructive resets against it. Use `supabase start` or link a dedicated dev project.');
      console.log('');
    }
  }

  console.log(`Summary: ${missingRequired.length} required missing, ${missingConditional.length} optional/conditional secrets unset.`);
  if (hasSecurityViolation) {
    process.exitCode = 2;
  }
}

main();
