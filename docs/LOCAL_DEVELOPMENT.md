# SpendSense — Local Development Setup Guide

This guide enables any SpendSense team member to clone the repository, configure the local development environment once, and run and test their assigned module safely without touching production credentials.

---

## 1. Required Software

| Tool | Minimum / Target Version | Purpose |
|---|---|---|
| **Git** | 2.40+ | Repository checkout & branch isolation |
| **Node.js** | 22.x (tested on `v22.17.1`) | Frontend, Backend, Admin Portal, `--env-file-if-exists` support |
| **pnpm** | `10.24.0` (`packageManager` in root `package.json`) | Monorepo workspace installs & task runner (`corepack enable`) |
| **Supabase CLI + Docker** | Supabase CLI `3.2+` (or `pnpm dlx supabase`) + Docker Desktop | Isolated local PostgreSQL, Auth, Storage, and Edge Functions |
| **Python** *(optional — ML & asset checks)* | 3.12+ | ML categorization tests & email/brand asset validation scripts |
| **Android Studio / JDK / Gradle** *(optional — Android only)* | JDK 17, Gradle 8.13, Android SDK Platform 35/36 | Native Android app builds & unit tests |

---

## 2. Repository Cloning & Branch Setup

1. Clone the repository:
   ```bash
   git clone https://github.com/digitaldodo/Arth.git SpendSense
   cd SpendSense
   ```
2. **Switch to your assigned team branch** (never commit directly to `main` — see [`ANTIGRAVITY.md`](../ANTIGRAVITY.md) and [`team/development-workflow.md`](../team/development-workflow.md)):
   - Ansh Gupta: `ansh`
   - Ayush Chaudhary: `ayush`
   - Arun Kushwah: `arun`
   - Akshat Kumar: `akshat`
   - Dev Chaudhary: `dev`
   ```bash
   git checkout <your-branch-name>
   ```
3. Install workspace dependencies and build shared TypeScript contracts:
   ```bash
   pnpm install --frozen-lockfile
   pnpm build:contracts
   ```

---

## 3. Environment Setup Instructions

SpendSense is a monorepo where **each workspace loads its own environment file** (a single root `.env` is **not** read automatically by Next.js, Fastify, Supabase Edge Functions, or Android Gradle):

| Workspace | Active Local Env File (Gitignored) | Tracked Template |
|---|---|---|
| Root shared bundle | `.env.team.local` | `.env.example` |
| `@arth/frontend` (`:3000`) | `frontend/.env.local` | `frontend/.env.example` |
| `@arth/backend` (`:3001`) | `backend/.env` | `backend/.env.example` |
| `@arth/admin` (`:3002`) | `admin/.env.local` | `admin/.env.example` |
| Supabase Edge Functions | `supabase/.env.local` | `supabase/.env.example` |
| Android (`android/`) | `~/.gradle/gradle.properties` or `-P` flags | `android/gradle.properties.example` |

### One-Command Setup Script

Run the setup & validation script from the repository root:

```bash
node scripts/setup-local-env.mjs
```

This script:
- Reads `.env.team.local` (if present) or `.env.example`
- Generates `frontend/.env.local`, `backend/.env`, `admin/.env.local`, and `supabase/.env.local`
- **Preserves any already-populated credentials** (never overwrites non-empty values)
- Reports missing required variables and verifies no secrets are exposed under `NEXT_PUBLIC_*` (without printing secret values)

To re-validate your configuration at any time without writing files:

```bash
node scripts/setup-local-env.mjs --check
```

---

## 4. Obtaining & Sharing the Shared Development Environment File Securely

> [!CAUTION]
> **NEVER** commit `.env`, `.env.local`, `.env.team.local`, or service-role keys to Git, and **NEVER** send `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET`, or OAuth Client Secrets over plain email, Slack, Discord, or WhatsApp.  
> **NEVER** distribute production credentials for local team development.

### How to Share `.env.team.local` Across the Team

1. **Recommended — Team Password/Secret Manager (1Password / Bitwarden Secrets):**
   - Store the shared development `.env.team.local` (containing only **development** Supabase keys) as a Secure Note in the team vault.
   - Each teammate downloads it to `<repo-root>/.env.team.local` and runs `node scripts/setup-local-env.mjs`.
2. **Alternative — Encrypted Bundle via `age` or `gpg`:**
   - Encrypt the development `.env.team.local` for teammates' public keys (`age -r <pubkey> -o env.team.local.age .env.team.local`) and share the encrypted file; decrypt locally to `.env.team.local`.
3. **Authorized Vercel Team Members (`vercel env pull`):**
   - If the Integration Lead has configured a dedicated **Development** environment in Vercel:
     ```bash
     pnpm dlx vercel login
     pnpm dlx vercel link
     pnpm dlx vercel env pull frontend/.env.local --environment=development
     ```
   - Do **not** pull `--environment=production` for local development.
4. **Zero-Shared-Secret Local Option (Local Supabase CLI):**
   - Each developer can run their own completely isolated Supabase stack locally with `supabase start` (see Section 5) and copy the printed local URL, `anon key`, `service_role key`, and `JWT secret` into `.env.team.local`.

---

## 5. Database Configuration & Migrations (Development Only)

> [!WARNING]
> Check `supabase/.temp/project-ref` before running any Supabase CLI remote command. If it references `fbmmkqdwkayrrsodueqd` (the hosted project used in production), **do NOT run `supabase db push` or `supabase db reset --linked` against it**.

### Option A: Isolated Local Supabase (Recommended)

1. Start Docker Desktop, then start local Supabase from the repo root:
   ```bash
   pnpm dlx supabase start
   ```
2. Apply all append-only migrations (`0001`–`0042`) and non-financial seed defaults (`supabase/seed.sql`):
   ```bash
   pnpm dlx supabase db reset
   ```
3. Run `pnpm dlx supabase status` and paste the local values into `.env.team.local`:
   - `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321`
   - `SUPABASE_URL=http://127.0.0.1:54321`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY=<local anon key>`
   - `SUPABASE_ANON_KEY=<local anon key>`
   - `SUPABASE_SERVICE_ROLE_KEY=<local service_role key>`
   - `SUPABASE_JWT_SECRET=<local JWT secret>`
4. Re-run `node scripts/setup-local-env.mjs` to distribute them to `frontend/.env.local` and `backend/.env`.

### Option B: Shared Development Supabase Project

1. Link **only** the dedicated development project ref (never the production ref):
   ```bash
   pnpm dlx supabase link --project-ref <DEV_PROJECT_REF>
   pnpm dlx supabase db push
   ```
2. Copy the development project URL, `anon` key, and `service_role` key from the **Dev** Supabase Dashboard -> **Project Settings -> API** into `.env.team.local` and run `node scripts/setup-local-env.mjs`.

*(Reminder: Migrations are strictly append-only. Use your reserved slot from `team/ownership.yml` and never edit `0001`–`0039`.)*

---

## 6. Google OAuth Local Callback Configuration

For Google sign-in to redirect back to your local server (`http://localhost:3000/auth/callback`) instead of failing or bouncing to production:

1. **Local Environment Variables (`frontend/.env.local`):**
   - `NEXT_PUBLIC_APP_URL=http://localhost:3000`
   - `NODE_ENV=development`
   - `frontend/src/lib/auth-config.ts` resolves OAuth callbacks to `http://localhost:3000/auth/callback`.
2. **Supabase Auth Redirect Allowlist:**
   - **Local Supabase CLI:** Already configured in `supabase/config.toml` (`site_url = "http://localhost:3000"` and `additional_redirect_urls` includes `http://localhost:3000/auth/callback` and `http://localhost:3000/**`).
   - **Shared Dev Supabase Dashboard:** Under **Authentication -> URL Configuration -> Redirect URLs**, ensure these exact entries exist:
     - `http://localhost:3000/auth/callback`
     - `http://localhost:3000/auth/confirm`
     - `http://localhost:3000/**`
3. **Google Cloud Console (Development OAuth Client):**
   - **Authorized JavaScript origins:** `http://localhost:3000`
   - **Authorized redirect URIs:** `https://<DEV_SUPABASE_PROJECT_REF>.supabase.co/auth/v1/callback` *(do NOT add `/auth/callback` to Google Cloud Console; Google redirects to Supabase, which then redirects to `http://localhost:3000/auth/callback`)*.
   - Paste the dev Client ID and Client Secret in your **Dev** Supabase Dashboard -> **Authentication -> Providers -> Google**.

---

## 7. Frontend Startup Command

From the repository root (ensure `pnpm build:contracts` has been run at least once):

```bash
pnpm dev:frontend
```

- Runs Next.js 16 on `http://localhost:3000`.
- Reads `frontend/.env.local`.

*(Optional Admin Portal on `http://localhost:3002`, reading `admin/.env.local`:)*
```bash
pnpm dev:admin
```

---

## 8. Backend Startup Command

From the repository root:

```bash
pnpm dev:backend
```

- Runs `tsx watch --env-file-if-exists=.env src/server.ts` inside `backend/` on `http://localhost:3001`.
- Automatically loads `backend/.env` in development without affecting Render production (`pnpm start:backend` runs `node dist/server.js`).

To start **both** Frontend (`:3000`) and Backend (`:3001`) together in parallel:

```bash
pnpm dev
```

Or Frontend + Backend + Admin (`:3002`):

```bash
pnpm dev:all
```

---

## 9. Android Setup Instructions (Optional)

1. Install **JDK 17**, **Android SDK Platform 35/36**, and **Gradle 8.13** (note: `android/gradle/wrapper` omits `gradle-wrapper.jar`, so `gradlew.bat` uses `gradle` on `PATH`).
2. Ensure `android/local.properties` (gitignored) points to your local Android SDK:
   ```properties
   sdk.dir=C:/Users/<YOU>/AppData/Local/Android/Sdk
   ```
3. Supply build config via `-P` flags, `~/.gradle/gradle.properties`, or shell env vars (see `android/gradle.properties.example`):
   ```powershell
   cd android
   gradle testLocalDebugUnitTest :app:assembleLocalDebug `
     -PARTH_SUPABASE_URL=http://10.0.2.2:54321 `
     -PARTH_SUPABASE_ANON_KEY=<YOUR_DEV_ANON_KEY> `
     -PARTH_WEB_URL=http://10.0.2.2:3000
   ```
   > [!NOTE]
   > `EnvironmentValidator.kt` requires `ARTH_API_URL` to use `https://`. If testing native sync against a local backend, expose port `3001` over an HTTPS dev tunnel (e.g., ngrok/cloudflared) and pass `-PARTH_API_URL=https://<your-tunnel>`.
4. Release APK builds (`assembleLocalRelease`, `assembleDirectSmsRelease`) require signing credentials in system env vars (`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`); debug builds do **not** require signing secrets.

---

## 10. Test & Validation Commands

Run from the repository root:

```bash
# Typecheck all TypeScript workspace packages
pnpm typecheck

# Build all packages (@arth/contracts, @arth/backend, @arth/frontend, @arth/admin)
pnpm build

# Lint frontend & admin
pnpm lint
pnpm lint:admin

# Unit & API tests
pnpm test:backend
pnpm test:admin
pnpm test:frontend

# Financial modules package tests
pnpm --filter @arth/backend exec tsx --test ../packages/financial-modules/src/modules/*/tests/*.test.ts

# ML categorization Python tests
python -m unittest discover -s ml/transaction-categorization -p "test_*.py" -v

# Supabase config, email templates & brand asset checks
python scripts/validate_spendsense_email_templates.py
python scripts/validate_spendsense_brand_assets.py
```

---

## 11. Troubleshooting Common Configuration Errors

| Symptom / Error | Likely Cause | Fix |
|---|---|---|
| `Missing Supabase credentials: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be defined` | `frontend/.env.local` is missing or empty | Fill Supabase dev URL & anon key in `.env.team.local` and run `node scripts/setup-local-env.mjs`. |
| Backend returns `401 Invalid or untrusted authentication token` or `JWT verification is not configured` | `backend/.env` is missing `SUPABASE_URL` / `SUPABASE_ANON_KEY` | Populate `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `backend/.env` and restart `pnpm dev:backend`. |
| Cannot find module `@arth/contracts` | Contracts package has not been compiled yet | Run `pnpm build:contracts` from the repo root. |
| Google OAuth redirects to `https://arth-9h3f.vercel.app` or fails on callback | `NEXT_PUBLIC_APP_URL` is wrong or `http://localhost:3000/auth/callback` is missing from Supabase Redirect URLs | Set `NEXT_PUBLIC_APP_URL=http://localhost:3000` in `frontend/.env.local` and add `http://localhost:3000/auth/callback` in Supabase Auth Redirect URLs. |
| Username sign-in or App Lock throws `not configured on this server` | `SUPABASE_SERVICE_ROLE_KEY` is missing in `frontend/.env.local` | Add the **dev** `SUPABASE_SERVICE_ROLE_KEY` to `frontend/.env.local` (or sign in with email + password / Google OAuth). |
| CORS error calling `http://localhost:3001` from `:3000` or `:3002` | `CORS_ORIGIN` in `backend/.env` does not include both frontend origins | Set `CORS_ORIGIN=http://localhost:3000,http://localhost:3002` in `backend/.env`. |
| Admin Portal shows backend offline or login resets after restart | Backend not running on `:3001` or `ADMIN_JWT_SECRET` unset | Start `pnpm dev:backend` and optionally set a stable `ADMIN_JWT_SECRET` in `backend/.env`. |
| Android build fails with `API_URL must use HTTPS` | `ARTH_API_URL` was set to `http://...` | `EnvironmentValidator.kt` enforces `https://` for `ARTH_API_URL`; use an HTTPS dev tunnel or deployed dev URL. |
