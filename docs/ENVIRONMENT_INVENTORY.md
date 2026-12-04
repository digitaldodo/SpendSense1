# SpendSense — Complete Environment Variable Inventory

> **Discovery Basis:** Extracted directly from source code (`process.env`, `Deno.env.get`, `BuildConfig`, `System.getenv`, `providers.gradleProperty` / `providers.environmentVariable`), build files, CI workflows, and runtime config across the SpendSense (`Arth`) monorepo.  
> **Vercel Retrieval Status:** `pnpm dlx vercel whoami` returned `Logged out` (no `.vercel/` link or `VERCEL_TOKEN` present in this environment). Therefore, live Development/Preview environment variables could **not** be downloaded from Vercel in this session. Availability in Vercel below reflects project configuration and deployment docs (`vercel.json`, `MANUAL_DEPLOYMENT.md`, `docs/GOOGLE_OAUTH_SETUP.md`, `docs/SUPABASE_CRON_SETUP.md`) rather than a live Vercel API dump.

---

## 1. How Each Package Loads Environment Variables

| Package / App | Loader Mechanism | Local File(s) Loaded | Loads Root `.env`? |
|---|---|---|---|
| `@arth/frontend` (`frontend/`) | Next.js 16 built-in env loader | `frontend/.env.local`, `frontend/.env.development`, `frontend/.env` | **No** |
| `@arth/admin` (`admin/`) | Next.js 16 built-in env loader | `admin/.env.local`, `admin/.env.development`, `admin/.env` | **No** |
| `@arth/backend` (`backend/`) | Node 22 / `tsx` `--env-file-if-exists=.env` in `dev` script; process env in `start` | `backend/.env` (dev) | **No** |
| `supabase/functions/` | Deno runtime (`Deno.env.get`) via `--env-file` or hosted secrets | `supabase/.env.local` (local `supabase functions serve`) | **No** |
| `android/` | Gradle `providers.gradleProperty` / `environmentVariable` and `System.getenv` | `-P...`, `~/.gradle/gradle.properties`, shell env (`local.properties` holds `sdk.dir` only) | **No** |
| `packages/contracts`, `packages/financial-modules`, `ml/`, `scripts/` | None | None (zero env reads) | N/A |

---

## 2. Complete Variable Inventory

### 2.1 Frontend (`@arth/frontend`)

| Variable Name | Consumer (`frontend/`) | Purpose | Req / Opt | Scope | Dev Value Source | Expected in Vercel? | Locked Secret? | Local Substitute Available? |
|---|---|---|---|---|---|---|---|---|
| `NEXT_PUBLIC_APP_URL` | `src/app/layout.tsx`, `src/lib/auth-config.ts` | Canonical app origin for OAuth redirects and `metadataBase` | Optional (dev defaults to `http://localhost:3000`) | Public | `.env.team.local` (`http://localhost:3000`) | Yes (plain/config) | No | Yes (`http://localhost:3000`) |
| `APP_URL` | `src/lib/auth-config.ts` | Server-side fallback for `NEXT_PUBLIC_APP_URL` | Optional | Server-only | Omit locally | Optional | No | Yes (`NEXT_PUBLIC_APP_URL`) |
| `NEXT_PUBLIC_SUPABASE_URL` | `src/lib/supabase/server.ts`, `src/proxy.ts`, `src/app/auth/callback/route.ts`, `src/app/api/native/auth/google/route.ts`, `src/lib/app-lock/server.ts`, `src/app/login/actions.ts`, `src/lib/server/sheets-worker.ts`, `src/lib/account-deletion/supabase-context.ts`, `src/app/api/auth/health/route.ts`, `src/app/api/diagnostic/auth-check/route.ts` | Development Supabase project API URL | **Required** | Public | Local `supabase status` or Team Dev Supabase Dashboard (not retrieved from Vercel) | Yes (Dev/Preview/Prod) | No | Yes (`http://127.0.0.1:54321` via `supabase start`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Same as `NEXT_PUBLIC_SUPABASE_URL` | Development Supabase RLS-enforced anon key | **Required** | Public | Local `supabase status` or Team Dev Supabase Dashboard (not retrieved from Vercel) | Yes (Dev/Preview/Prod) | No (public key, but project-bound) | Yes (local `supabase start` anon key) |
| `INTERNAL_API_URL` | `src/lib/server-config.ts`, `src/app/api/diagnostic/auth-check/route.ts` | Server-side Fastify backend base URL for BFF `/api/backend/*` routes | **Required in prod**; Optional in dev (defaults to `http://localhost:3001`) | Server-only | `.env.team.local` (`http://localhost:3001`) | Yes (Prod/Preview) | No | Yes (`http://localhost:3001`) |
| `NEXT_PUBLIC_API_URL` | `src/lib/api-client/index.ts`, `src/lib/server-config.ts`, `src/app/api/diagnostic/auth-check/route.ts` | Browser fallback API URL & server fallback | Optional (defaults to `http://localhost:3001`) | Public | `.env.team.local` (`http://localhost:3001`) | Optional | No | Yes (`http://localhost:3001`) |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/app/login/actions.ts`, `src/lib/app-lock/server.ts`, `src/lib/account-deletion/supabase-context.ts`, `src/lib/server/sheets-worker.ts`, `src/app/api/auth/health/route.ts`, `src/app/api/diagnostic/auth-check/route.ts` | Privileged RLS-bypassing Supabase client for username lookup, WebAuthn App Lock, account deletion, outbox worker | Conditional (required for username login, App Lock, account deletion) | **Server-only** | Local `supabase status` or Dev Supabase Dashboard (unavailable via Vercel) | Yes (Encrypted/Sensitive Secret) | **Yes** | Yes (local `supabase start` service_role key; omit if only testing email/Google OAuth) |
| `SUPABASE_SERVICE_KEY` / `SUPABASE_SECRET_KEY` | Same as above **except** `src/lib/app-lock/server.ts` | Legacy/alternative aliases for `SUPABASE_SERVICE_ROLE_KEY` | Optional (do not set if `SUPABASE_SERVICE_ROLE_KEY` is set) | **Server-only** | Prefer `SUPABASE_SERVICE_ROLE_KEY` | No | **Yes** | Use `SUPABASE_SERVICE_ROLE_KEY` |
| `CRON_SECRET` | `src/app/api/sync/sheets/route.ts`, `src/app/api/sync/reconcile/route.ts` | Bearer / `x-cron-secret` auth for scheduled sync endpoints | Required in prod; Optional in dev (non-prod permits calls if unset) | **Server-only** | Generate locally (`openssl rand -hex 32`) | Yes (Sensitive Secret) | **Yes** | Yes (unset in dev bypasses check when `NODE_ENV !== 'production'`, or use local random string) |
| `RESEND_API_KEY` | `src/lib/account-deletion/supabase-context.ts` | Sends account deletion confirmation email | Optional | **Server-only** | Resend Dashboard dev key (unavailable) | Optional | **Yes** | Yes (omitting skips email send gracefully) |
| `EMAIL_FROM` / `ADMIN_EMAIL_FROM` | `src/lib/account-deletion/supabase-context.ts` | Sender address for account deletion email | Optional | Server-only | Resend verified sender | Optional | No | Yes (not needed if `RESEND_API_KEY` is unset) |
| `GITHUB_REPOSITORY` | `src/lib/android-release-asset.ts` | `owner/repo` slug for Android APK download routes | Optional (defaults to `digitaldodo/Arth`) | Server-only | `.env.team.local` (`digitaldodo/Arth`) | Optional | No | Yes (`digitaldodo/Arth`) |
| `GITHUB_TOKEN` | `src/lib/android-release-asset.ts` | GitHub API token for release asset lookups | Optional | **Server-only** | GitHub PAT (unavailable) | Optional | **Yes** | Yes (public repo works unauthenticated within rate limits) |
| `ANDROID_RELEASE_CERT_SHA256` | `src/app/.well-known/assetlinks.json/route.ts` | Comma-separated SHA-256 fingerprints for Android TWA Asset Links | Optional (has built-in default fingerprint) | Server-only | Debug keystore SHA-256 if testing TWA locally | Optional | No | Yes (built-in default) |
| `NODE_ENV` | Next.js runtime, `usePwaUpdate.ts`, route cookie `secure` flags | Runtime mode (`development` / `production` / `test`) | Optional (Next.js sets automatically) | Public/Server | `development` | Platform-managed | No | Yes (`development`) |

### 2.2 Backend (`@arth/backend`)

| Variable Name | Consumer (`backend/`) | Purpose | Req / Opt | Scope | Dev Value Source | In Vercel? | Locked Secret? | Local Substitute Available? |
|---|---|---|---|---|---|---|---|---|
| `PORT` | `src/config/index.ts` | Fastify HTTP listen port | Optional (defaults to `3001`) | Server-only | `backend/.env` (`3001`) | No (Render) | No | Yes (`3001`) |
| `HOST` | `src/config/index.ts` | Network bind interface | Optional (defaults to `0.0.0.0`) | Server-only | `backend/.env` (`0.0.0.0`) | No (Render) | No | Yes (`0.0.0.0`) |
| `NODE_ENV` | `src/config/index.ts` | Controls Fastify logger and test behavior | Optional (defaults to `development`) | Server-only | `backend/.env` (`development`) | No (Render) | No | Yes (`development`) |
| `CORS_ORIGIN` | `src/config/index.ts`, `src/plugins/cors.ts` | Allowed browser origins (comma-separated) | Optional (defaults to `http://localhost:3000,http://localhost:3002`) | Server-only | `backend/.env` | No (Render) | No | Yes (`http://localhost:3000,http://localhost:3002`) |
| `SUPABASE_URL` | `src/config/index.ts`, `src/plugins/auth.ts` | Development Supabase URL for JWKS & PostgREST RPCs | **Required** | Server-only | Local `supabase status` or Dev Supabase Dashboard | No (Render) | No | Yes (`http://127.0.0.1:54321`) |
| `SUPABASE_ANON_KEY` | `src/config/index.ts`, `src/plugins/auth.ts` | Development Supabase anon key for user-scoped PostgREST queries | **Required** | Server-only | Local `supabase status` or Dev Supabase Dashboard | No (Render) | No | Yes (local `supabase start` anon key) |
| `SUPABASE_JWT_SECRET` | `src/config/index.ts`, `src/plugins/auth.ts`, `src/modules/admin/admin.routes.ts` | HS256 JWT verification secret (also fallback for `ADMIN_JWT_SECRET`) | Optional (falls back to JWKS / `/auth/v1/user`) | **Server-only** | Local `supabase status` or Dev Supabase Dashboard | No (Render) | **Yes** | Yes (omitting uses JWKS / `/auth/v1/user` verification) |
| `JWT_AUDIENCE` | `src/config/index.ts`, `src/plugins/auth.ts` | Expected JWT `aud` claim | Optional (defaults to `authenticated`) | Server-only | `backend/.env` (`authenticated`) | No (Render) | No | Yes (`authenticated`) |
| `JWT_ISSUER` | `src/config/index.ts`, `src/plugins/auth.ts` | Expected JWT `iss` claim override | Optional (defaults to `${SUPABASE_URL}/auth/v1`) | Server-only | Omit locally | No (Render) | No | Yes (derived from `SUPABASE_URL`) |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/modules/admin/admin.repository.ts`, `src/modules/admin/admin.service.ts` | Persists Admin Portal state in Supabase when set | Optional in dev | **Server-only** | Local `supabase status` or Dev Supabase Dashboard | No (Render) | **Yes** | Yes (`LocalAdminRepository` uses `backend/.local-admin-state.json` when unset) |
| `ADMIN_JWT_SECRET` | `src/modules/admin/admin.routes.ts` | HMAC signing key for Admin Portal sessions | Optional in dev | **Server-only** | Generate locally or omit | No (Render) | **Yes** | Yes (falls back to `SUPABASE_JWT_SECRET` or ephemeral dev token) |
| `ADMIN_APP_URL` | `src/modules/admin/admin.service.ts` | Base URL for admin password reset emails | Optional (defaults to `http://localhost:3002`) | Server-only | `backend/.env` (`http://localhost:3002`) | No (Render) | No | Yes (`http://localhost:3002`) |
| `RESEND_API_KEY` | `src/modules/admin/admin.routes.ts`, `admin.mailer.ts` | Sends admin verification OTP & reset emails | Optional in dev | **Server-only** | Resend Dashboard dev key | No (Render) | **Yes** | Yes (writes emails to `backend/.local-admin-mailbox.json`) |
| `ADMIN_MAIL_FROM` | `src/modules/admin/admin.routes.ts`, `admin.mailer.ts` | Sender address for Admin Portal emails | Optional in dev | Server-only | Resend verified sender | No (Render) | No | Yes (local mailbox used if unset) |
| `GITHUB_REPOSITORY` | `src/modules/admin/admin.telemetry.ts` | GitHub repo slug for admin release telemetry | Optional (defaults to `digitaldodo/Arth`) | Server-only | `backend/.env` | No (Render) | No | Yes (`digitaldodo/Arth`) |
| `GITHUB_TOKEN` | `src/modules/admin/admin.telemetry.ts` | GitHub API token for release telemetry | Optional | **Server-only** | GitHub PAT | No (Render) | **Yes** | Yes (unauthenticated public API) |

### 2.3 Admin Portal (`@arth/admin`)

| Variable Name | Consumer (`admin/`) | Purpose | Req / Opt | Scope | Dev Value Source | In Vercel? | Locked Secret? | Local Substitute Available? |
|---|---|---|---|---|---|---|---|---|
| `ADMIN_BACKEND_URL` | `src/lib/admin-session.ts`, `src/app/api/admin/[...segments]/route.ts` | Fastify backend URL for admin BFF proxy | Optional (defaults to `http://127.0.0.1:3001`) | Server-only | `admin/.env.local` (`http://127.0.0.1:3001`) | Separate app (if deployed) | No | Yes (`http://127.0.0.1:3001`) |
| `NODE_ENV` | `src/app/api/admin/[...segments]/route.ts` | Controls `secure` flag on `spendsense_admin_session` cookie | Optional (Next.js sets) | Server-only | `admin/.env.local` (`development`) | Platform-managed | No | Yes (`development`) |
| `NEXT_PUBLIC_ADMIN_PORTAL_NAME` | Declared in `admin/.env.example` (unused in `admin/src/`) | Reserved display metadata | Optional | Public | `admin/.env.local` (`SpendSense Admin`) | No | No | Yes (`SpendSense Admin`) |

### 2.4 Supabase Edge Functions (`supabase/functions/`)

| Variable Name | Consumer (`supabase/functions/`) | Purpose | Req / Opt | Scope | Dev Value Source | In Vercel? | Locked Secret? | Local Substitute Available? |
|---|---|---|---|---|---|---|---|---|
| `CRON_SECRET` | `_shared/auth.ts`, `sheets-sync/index.ts`, `sheets-reconcile/index.ts` | Shared bearer token between Supabase Edge Functions and `/api/sync/*` | Required in prod; Optional in dev | **Server-only** | `supabase/.env.local` | Shared with Vercel | **Yes** | Yes (set `ENVIRONMENT=development` to allow local testing) |
| `APP_URL` | `sheets-sync/index.ts`, `sheets-reconcile/index.ts` | Target Next.js web URL called by Edge Functions | Optional (defaults to `https://arth-9h3f.vercel.app`) | Server-only | `supabase/.env.local` (`http://localhost:3000` or `http://host.docker.internal:3000`) | No (Supabase Secret) | No | Yes (`http://localhost:3000`) |
| `ENVIRONMENT` / `DENO_ENV` | `_shared/auth.ts` | Enables dev cron bypass when `CRON_SECRET` is unset | Optional (defaults to `production`) | Server-only | `supabase/.env.local` (`development`) | No (Supabase Secret) | No | Yes (`development`) |

### 2.5 Android (`android/`)

| Variable Name | Consumer (`android/`) | Purpose | Req / Opt | Scope | Dev Value Source | In Vercel? | Locked Secret? | Local Substitute Available? |
|---|---|---|---|---|---|---|---|---|
| `ARTH_SUPABASE_URL` | `android/app/build.gradle` -> `BuildConfig.SUPABASE_URL` | Supabase API URL baked into APK | Optional (defaults to hosted URL in `build.gradle`) | Public (`BuildConfig`) | `-PARTH_SUPABASE_URL` / `~/.gradle/gradle.properties` / env | No | No | Yes (`http://10.0.2.2:54321` for emulator) |
| `ARTH_SUPABASE_ANON_KEY` | `android/app/build.gradle` -> `BuildConfig.SUPABASE_ANON_KEY` | Supabase anon key baked into APK | **Required** for Android Supabase auth/sync | Public (`BuildConfig`) | `-PARTH_SUPABASE_ANON_KEY` / `~/.gradle/gradle.properties` / env | No | No | Yes (local `supabase start` anon key) |
| `ARTH_API_URL` | `android/app/build.gradle` -> `BuildConfig.API_URL` | Backend/BFF API base URL (`EnvironmentValidator` enforces `https://`) | Optional (defaults to hosted Render URL) | Public (`BuildConfig`) | HTTPS dev tunnel or dev server | No | No | Dev HTTPS tunnel required for `EnvironmentValidator` |
| `ARTH_WEB_URL` | `android/app/build.gradle` -> `BuildConfig.WEB_URL` | Web base URL for native OAuth fallback & update checker | Optional (defaults to hosted Vercel URL) | Public (`BuildConfig`) | `-PARTH_WEB_URL` | No | No | Yes (`http://10.0.2.2:3000` for emulator) |
| `GOOGLE_WEB_CLIENT_ID` | `android/app/build.gradle` -> `BuildConfig.GOOGLE_WEB_CLIENT_ID`, `GoogleAuthManager.kt` | OAuth 2.0 Web Client ID for Android Credential Manager | Optional (defaults to existing client ID in `build.gradle`) | Public (`BuildConfig`) | Dev Google Cloud OAuth Web Client ID | No | No | Yes (dev OAuth Web Client ID) |
| `VERSION_CODE` (`versionCode`), `VERSION_NAME` (`versionName`), `BUILD_NUMBER` (`GITHUB_RUN_NUMBER`), `BUILD_COMMIT` (`GITHUB_SHA`) | `android/app/build.gradle`, `android/installer/build.gradle` | Build versioning metadata | Optional | Build-time | Gradle properties / git rev-parse fallback | No | No | Yes (automatic defaults) |
| `ANDROID_KEYSTORE_PATH` (`KEYSTORE_FILE`), `ANDROID_KEYSTORE_PASSWORD` (`KEYSTORE_PASSWORD`), `ANDROID_KEY_ALIAS` (`KEY_ALIAS`), `ANDROID_KEY_PASSWORD` (`KEY_PASSWORD`) | `android/app/build.gradle`, `android/installer/build.gradle` (`System.getenv` only) | Release APK & Installer signing | Required **only** for release APKs | Build **Secret** | Local debug/dev keystore for release testing; CI uses GitHub Secrets (`ANDROID_KEYSTORE_BASE64`, etc.) | No | **Yes** | Yes (use debug builds `assembleLocalDebug` without signing secrets) |

### 2.6 Legacy / Discontinued Google Sheets & GCP Workload Identity Federation (`frontend/`)

> Note: `drainUserOutbox()` in `frontend/src/lib/server/sheets-worker.ts` currently returns *"Google Sheets synchronization has been discontinued."* These variables are still read by `frontend/src/lib/server/google-auth.ts` and unit tests (`google-sheets-oidc-auth.test.ts`, `google-sheets-auth-decoder.test.ts`). Not required for local development.

- **Keyless Vercel OIDC / GCP WIF (Server-only, Optional):** `GCP_PROJECT_NUMBER`, `GCP_WORKLOAD_IDENTITY_POOL_ID`, `GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID`, `GCP_SERVICE_ACCOUNT_EMAIL`, `GCP_PROVIDER_RESOURCE_NAME`, `GCP_AUDIENCE_MODE`, `GCP_AUDIENCE`, `VERCEL_TEAM_SLUG`, `VERCEL_PROJECT_OWNER`.
- **Local Service Account Key Fallback (Server-only SECRETS, Optional):** `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`, `GOOGLE_SERVICE_ACCOUNT_KEY`, `GOOGLE_CREDENTIALS`, `GOOGLE_APPLICATION_CREDENTIALS`.

### 2.7 Platform-Injected & CI Variables (Do Not Configure Manually)

- **Vercel System Vars (read in `auth-config.ts`, `build-sw.cjs`, `api/version`, `api/diagnostic/auth-check`):** `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_GIT_COMMIT_SHA`, `NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA`.
- **GitHub Actions Android Release (`.github/workflows/android-release.yml`):** `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `GITHUB_TOKEN`, `GITHUB_RUN_NUMBER`, `GITHUB_SHA`, `ANDROID_REPOSITORY`, `FULL_VERSION`, `RELEASE_DATE`, `APK_SIZE`, `APK_SHA256`, `SMS_APK_SIZE`, `SMS_APK_SHA256`, `INSTALLER_SIZE`, `INSTALLER_SHA256`, `CERTIFICATE_SHA256`.

---

## 3. Duplicates, Conflicts & Stale Documentation Variables

### 3.1 Duplicate Variables Across Packages
| Concept | Frontend | Backend | Admin | Android | Edge Functions |
|---|---|---|---|---|---|
| Supabase URL | `NEXT_PUBLIC_SUPABASE_URL` *(fallback: `SUPABASE_URL`)* | `SUPABASE_URL` *(fallback: `NEXT_PUBLIC_SUPABASE_URL`)* | — | `ARTH_SUPABASE_URL` | — |
| Supabase Anon Key | `NEXT_PUBLIC_SUPABASE_ANON_KEY` *(fallback: `SUPABASE_ANON_KEY` in health/diag)* | `SUPABASE_ANON_KEY` *(fallback: `NEXT_PUBLIC_SUPABASE_ANON_KEY`)* | — | `ARTH_SUPABASE_ANON_KEY` | — |
| Backend URL | `INTERNAL_API_URL` *(fallback: `NEXT_PUBLIC_API_URL`)* | — | `ADMIN_BACKEND_URL` | `ARTH_API_URL` | — |
| Web App URL | `NEXT_PUBLIC_APP_URL` *(fallback: `APP_URL`)* | `ADMIN_APP_URL` (admin resets) | — | `ARTH_WEB_URL` | `APP_URL` |
| Service Role Key | `SUPABASE_SERVICE_ROLE_KEY` *(aliases `SUPABASE_SERVICE_KEY`, `SUPABASE_SECRET_KEY` — except `app-lock/server.ts`)* | `SUPABASE_SERVICE_ROLE_KEY` | — | Never allowed | Never allowed |

### 3.2 Naming Conflicts to Watch Out For
1. **Resend Sender Address (`ADMIN_MAIL_FROM` vs `EMAIL_FROM` / `ADMIN_EMAIL_FROM`)**:
   - `backend/src/modules/admin/admin.routes.ts` reads `ADMIN_MAIL_FROM`.
   - `frontend/src/lib/account-deletion/supabase-context.ts` reads `EMAIL_FROM` or `ADMIN_EMAIL_FROM` (with an `E`).
   - **Action:** Set `ADMIN_MAIL_FROM` in `backend/.env` and `EMAIL_FROM` in `frontend/.env.local` if using Resend.
2. **`SUPABASE_SERVICE_ROLE_KEY` Alias Inconsistency**:
   - `login/actions.ts`, `sheets-worker.ts`, `account-deletion/supabase-context.ts`, and `auth/health` accept `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_SERVICE_KEY`, or `SUPABASE_SECRET_KEY`.
   - `frontend/src/lib/app-lock/server.ts` and `backend/src/modules/admin/*` accept **only** `SUPABASE_SERVICE_ROLE_KEY`.
   - **Action:** Always standardize on `SUPABASE_SERVICE_ROLE_KEY`.
3. **Environment Flag (`NODE_ENV` vs `ENVIRONMENT` / `DENO_ENV`)**:
   - Node/Next.js apps read `NODE_ENV`; Supabase Edge Functions read `ENVIRONMENT` or `DENO_ENV`.

### 3.3 Stale Variables in Legacy Docs (Not Used in Runtime Code)
- `GOOGLE_SHEETS_SPREADSHEET_ID`: Listed in `ANTIGRAVITY.md` (Phase 00), unused in code (spreadsheet IDs are stored per-user in `user_sheet_connections`).
- `GCP_PROJECT_ID`: Listed in `ANTIGRAVITY.md` and previous `.env.example`, only used in tests (`google-sheets-oidc-auth.test.ts`), not read by `google-auth.ts`.
- `JWT_SECRET`: Mentioned in `MANUAL_DEPLOYMENT.md`, actual variable name in backend code is `SUPABASE_JWT_SECRET`.
- `NEXT_PUBLIC_ADMIN_PORTAL_NAME`: Declared in `admin/.env.example`, not currently read in `admin/src/`.

---

## 4. Unavailable / Locked Credentials & How to Obtain Dev Values

| Credential | Status in This Bundle | Original Service | How to Obtain or Regenerate for Development |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` | Unavailable (Vercel logged out; `fbmmkqdwkayrrsodueqd` is production) | Supabase | Run `supabase start` locally (`http://127.0.0.1:54321`) **or** create/use a shared **development** Supabase project in Supabase Dashboard -> Project Settings -> API. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_ANON_KEY` | Unavailable | Supabase | Copy `anon key` from `supabase status` (local) or the shared Dev Supabase Dashboard -> Project Settings -> API. |
| `SUPABASE_SERVICE_ROLE_KEY` | Unavailable (Sensitive Secret; never use production key locally) | Supabase | Copy `service_role` key from `supabase status` (local) or the shared Dev Supabase Dashboard -> Project Settings -> API. |
| `SUPABASE_JWT_SECRET` | Unavailable (Sensitive Secret; optional in dev) | Supabase | Copy `JWT Secret` from `supabase status` (local) or Dev Supabase Dashboard -> Project Settings -> API -> JWT Settings. |
| `CRON_SECRET` | Unavailable (Sensitive Secret; optional in dev) | SpendSense / Supabase Vault | Generate a new local secret (`openssl rand -hex 32`) and configure matching values in `frontend/.env.local` and `supabase/.env.local`. |
| `ADMIN_JWT_SECRET` | Unavailable (optional in dev) | SpendSense Backend | Generate locally (`openssl rand -hex 32`) or leave unset to use an ephemeral dev secret. |
| `RESEND_API_KEY` | Unavailable (optional in dev) | Resend | Create a dev API key in Resend Dashboard -> API Keys, or leave unset to use `backend/.local-admin-mailbox.json`. |
| `GITHUB_TOKEN` | Unavailable (optional) | GitHub | Create a read-only GitHub PAT if hitting unauthenticated rate limits on `digitaldodo/Arth`. |
| `ANDROID_KEYSTORE_*` | Unavailable (release CI secrets) | Android Keystore / GitHub Secrets | Not needed for debug builds (`assembleLocalDebug`). For local release signing tests, generate a throwaway dev keystore with `keytool`. |
| Google OAuth Client Secret | Managed inside Supabase Auth (not in app `.env`) | Google Cloud Console -> Credentials | Configure a development Web OAuth Client in Google Cloud Console and paste Client ID & Secret into the **Dev** Supabase Dashboard -> Auth -> Providers -> Google. |
