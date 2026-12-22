<div align="center">

<img src="frontend/public/logo.png" alt="G-Chat logo" width="120" />

# G-Chat

Anonymous one-on-one chat for students of Government Engineering College Palakkad.

</div>

---

## Overview

G-Chat is a web chat app for `@gecskp.ac.in` accounts. Students sign in, pick a nickname and an avatar, and either get matched with a random student or start a private chat with a friend. Other users see only your nickname and avatar. Real names and email addresses are never shown in chat.

The project includes the React client, an Express API, Socket.IO real-time transport, push notifications, moderation tools, and an admin dashboard.

**Contents:** [Features](#features) · [Tech stack](#tech-stack) · [Project structure](#project-structure) · [Local development](#local-development) · [Environment variables](#environment-variables) · [Maintenance mode](#maintenance-mode) · [Admin accounts](#admin-accounts) · [VAPID keys](#vapid-keys) · [Testing](#testing) · [Deploying](#deploying) · [Security notes](#security-notes) · [Third-party services](#third-party-services) · [Data and privacy](#data-and-privacy) · [Contributing](#contributing) · [License](#license) · [Credits](#credits)

## Features

### Chat

- Random one-on-one matchmaking over Socket.IO, with the option to end a chat and look for another match.
- Real-time messaging with persisted conversations.
- Replies, a six-emoji reaction picker, message unsend, and typing indicators.
- GIF search and sending through the Klipy API.
- English and Manglish profanity filtering for messages and nicknames. Message text is filtered before it is encrypted and stored.
- User reporting with a reason and an optional description; reported conversations are kept for admin review and can be read by admins.
- A Brick Breaker mini game that can be opened while waiting in the matchmaking queue.

### Umesh bot

- Umesh is an optional, clearly labeled AI bot that appears only while a user is waiting in the matchmaking queue.
- It must be enabled by an operator with `BOT_ENABLED=true`; it is disabled by default.
- The user can accept or ignore the offer and can leave the bot chat at any time.
- Bot chats are not stored in MongoDB; only a short in-memory history is kept and it expires after inactivity.
- Umesh is an AI bot. G-Chat does not save your messages with it, but they are sent to third-party AI services (Google Gemini, or Groq if Gemini is unavailable), which may process them under their own terms. Please do not share personal details. When the Groq variables are not set, the disclosure mentions only Google Gemini.
- The bot is never a user: it does not appear in the online count, friends, reports, push notifications, or the question game.
- The bot system prompt (`backend/src/bot/umeshSystemPrompt.txt`) and bot data lists, including the blocked-phrase lists, are public in this repository; deployers must not rely on their secrecy.

### Friends

- Send a friend request from an active chat; the other person can accept or decline
- Friends list with online status, per-friend online notification settings, and friend removal
- Private chat invites: an invite to an online friend expires after 30 seconds, and an invite to an offline friend is delivered by push notification and expires after 2 minutes
- Up to 50 friends per account, with server-side rate limits on requests and invites

### Question game

- A two-player game started from an active chat
- The inviter picks a topic or chooses "Surprise me", and can allow deep questions
- Ten topics, including College Life, Campus & Hostel, Tech & Career, Food & Drinks, and Movies & Music
- Questions alternate between the two players, and either player can move to the next question, pass, or end the game

### Accounts and profile

- Signup with an `@gecskp.ac.in` email and password, followed by email verification
- Password login and Google Sign-In (Google ID tokens are verified on the backend and must belong to the college domain)
- Forgot-password and reset-password flow
- JWT access tokens and 7-day refresh tokens
- Unique, case-insensitive nicknames with format and profanity checks
- Avatar editor with hair, face, eyes, mouth, and extras categories, plus randomize and reset

### Notifications

- Web Push notifications using VAPID: match availability, a friend coming online, and friend chat invites
- A daily prime-time notification at 20:00 IST
- Pause notifications for 1 day, 1 week, or forever, with a resume control
- A master friend-online notification switch and an "Appear offline" privacy setting
- The landing page shows the number of unique users currently online

### Moderation and admin

- Admin dashboard with platform statistics, report review, user lookup, ban and unban actions, and user feedback
- Admin access is enforced by backend middleware, not only by the frontend route guard
- Banned accounts are blocked at login
- The online count is based on unique authenticated users, not raw socket connections, so multiple tabs count once

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 7, React Router 7, Tailwind CSS 4, Socket.IO client 4, emoji-mart, lucide-react |
| Backend | Node.js (ES modules), Express 5, Socket.IO 4, Mongoose 9, JWT, bcrypt, web-push 3, google-auth-library, express-rate-limit, glin-profanity |
| Database | MongoDB |
| Email | Brevo HTTP API |
| GIF search | Klipy API |
| Frontend hosting | Vercel (SPA rewrite in `frontend/vercel.json`) |

## Project structure

```text
chat-app/
|-- backend/
|   |-- src/
|   |   |-- config/        environment, database, GIFs, reactions, bot
|   |   |-- controllers/   auth, messages, friends, push, admin, GIFs
|   |   |-- data/          question bank, Manglish profanity list, bot safety data
|   |   |-- bot/           Umesh prompt, safety checks, providers, session service
|   |   |-- games/         question game logic
|   |   |-- jobs/          prime-time notifier
|   |   |-- middleware/    auth, admin, nickname, error handling
|   |   |-- models/        Mongoose models
|   |   |-- routes/        Express routes
|   |   |-- services/      auth, Google verification, push pause
|   |   |-- sockets/       matchmaking, messages, friends, presence
|   |   `-- utils/         encryption, email, profanity, cleanup
|   |-- scripts/           one-off migration scripts
|   `-- test/              backend tests
`-- frontend/
    |-- public/            logo, favicons, PWA manifest, service worker
    `-- src/
        |-- components/    chat, avatar, friends, settings, install UI
        |-- constants/     shared client constants
        |-- context/       auth and socket providers
        |-- hooks/         chat, friends, push, privacy, games
        |-- pages/         route pages
        |-- services/      API and Google Identity helpers
        |-- styles/        shared styles
        `-- utils/         avatar, token, and client helpers
```

## Local development

### Prerequisites

- A current Node.js LTS release (the repository does not pin a version)
- A MongoDB database and its connection string
- A VAPID key pair for Web Push (see [VAPID keys](#vapid-keys))
- A Brevo API key for verification and password-reset email
- Optional: a Google OAuth web client ID for Google Sign-In
- Optional: a Klipy API key for GIF search

### 1. Clone

```bash
git clone https://github.com/abs004/chat-app.git
cd chat-app
```

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env
```

Fill in `backend/.env` (see [Environment variables](#environment-variables)), then start the server:

```bash
npm run dev
```

The server reads `PORT` and defaults to `3000`. The real `backend/.env` file is gitignored and must be created manually from `backend/.env.example`.

In a second terminal:

```bash
cd frontend
npm install
cp .env.example .env
```

Set `VITE_API_URL` to your backend URL in `frontend/.env`, then start Vite:

```bash
npm run dev
```

## Environment variables

Copy `.env.example` to `.env` in each folder and fill in your own values. Never commit a real `.env` file. The example files mark required and optional variables and show code defaults; optional variables are commented out so the code defaults apply unless you uncomment them.

### Backend (`backend/.env`)

Generate secrets with a cryptography-safe random source. For example, `JWT_SECRET` and `REFRESH_TOKEN_SECRET` can each be generated with `openssl rand -base64 48` or `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. `MESSAGE_ENCRYPTION_KEY` must be exactly 64 hexadecimal characters (32 random bytes); generate it with `openssl rand -hex 32` or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Generate the VAPID pair with `npx web-push generate-vapid-keys` from `backend` (see [VAPID keys](#vapid-keys)).

| Variable | Required | Purpose and defaults |
|---|---|---|
| `MONGO_URI` | Yes | MongoDB connection string. |
| `JWT_SECRET` | Yes | Long random secret that signs access tokens. |
| `REFRESH_TOKEN_SECRET` | Yes | Long random secret that signs refresh tokens; use a different value from `JWT_SECRET`. |
| `MESSAGE_ENCRYPTION_KEY` | Yes | Exactly 64 hex characters (32 bytes) for server-side AES-256-GCM message encryption. This is not end-to-end encryption; keep it secret and unchanged while stored messages must remain readable. |
| `CLIENT_ORIGIN` | Yes | Allowed frontend origin for CORS and Socket.IO. |
| `BREVO_API_KEY` | Yes | Brevo API key used for transactional email. |
| `ADMIN_EMAIL` | Yes | Recipient address for new-report notification emails only. It does not grant admin access; see [Admin accounts](#admin-accounts). |
| `VAPID_PUBLIC_KEY` | Yes | Web Push public key. |
| `VAPID_PRIVATE_KEY` | Yes | Web Push private key. |
| `VAPID_EMAIL` | Yes | VAPID contact email address or URL passed to `web-push`. |
| `PORT` | No | HTTP port; defaults to `3000`. |
| `JWT_EXPIRES_IN` | No | Access-token lifetime; defaults to `15m`. |
| `NODE_ENV` | No | Runtime environment; defaults to `development`. |
| `EMAIL_FROM` | No | Sender address for email; defaults to `noreply@campuschat.app`. |
| `APP_URL` | No | Frontend base URL used in verification links; defaults to `http://localhost:5173`. |
| `PUSH_ALLOWED_ENDPOINT_HOSTS` | No | Comma-separated extra Web Push endpoint host suffixes appended to the built-in allowlist (`fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`); defaults to empty. |
| `GOOGLE_CLIENT_ID` | No | Google OAuth client ID. Optional; Google Sign-In returns `503` until this is set. Defaults to empty. |
| `GOOGLE_REQUIRE_HD` | No | Only the exact value `true` (after trimming/lowercasing) requires the Google hosted-domain claim to match the college domain; defaults to `false`. |
| `KLIPY_API_KEY` | No | Klipy API key. Optional; GIF search returns `503` until this is set. Defaults to empty. |
| `MAINTENANCE_FORCE_ON` | No | Emergency force-on override. When truthy (`true`, `1`, `yes`, `on`), maintenance is on regardless of the database setting; admins can still sign in. Leave unset/`false` for normal dashboard control. Defaults to false. |
| `VITE_MAINTENANCE_MODE` | No | Legacy fallback name read by the backend only when `MAINTENANCE_FORCE_ON` is unset or empty. Prefer `MAINTENANCE_FORCE_ON`. Defaults to false. |
| `MAINTENANCE_GRACE_MS` | No | Grace period in milliseconds before non-admin sockets are disconnected when maintenance is turned on; defaults to `4000`. |
| `PRIME_TIME_ENABLED` | No | Enables the daily prime-time notification job. Enabled by default; set exactly `false` (after trimming/lowercasing) to disable. |
| `PRIME_TIME_HOUR_IST` | No | Scheduled hour in IST (`0`-`23`); defaults to `20`. |
| `PRIME_TIME_CATCHUP_MINUTES` | No | Catch-up window in minutes after the scheduled hour; defaults to `60`. |
| `BOT_ENABLED` | No | Enables the Umesh bot. Defaults to `false`. |
| `BOT_PROVIDER` | No | Primary bot AI provider, `gemini` or `groq`; defaults to `gemini`. |
| `GEMINI_API_KEY` | No | Gemini API key. Leave empty to keep a Gemini-primary bot disabled. Defaults to empty. |
| `BOT_MODEL` | No | Exact Gemini model id when Gemini is the primary provider. Required for a Gemini primary; there is no default. |
| `BOT_FALLBACK_MODEL` | No | Optional fallback model id on the same provider, used once when the primary model fails for any reason (including timeouts); empty disables it. |
| `BOT_FALLBACK_PROVIDER` | No | Optional second provider (`gemini` or `groq`), used when the primary provider fails. Empty disables cross-provider failover. |
| `GROQ_API_KEY` | No | Groq API key. Groq is configured only when both this and `GROQ_MODEL` are set. Defaults to empty. |
| `GROQ_MODEL` | No | Exact Groq model id, for example a current production model such as `openai/gpt-oss-120b`. Required for Groq (primary or fallback); no default. |
| `BOT_OFFER_DELAY_SECONDS` | No | Seconds in the matchmaking queue before the bot is offered; defaults to `5`. |
| `BOT_MAX_REPLIES_PER_SESSION` | No | Maximum counted conversational replies per session; defaults to `25`. Crisis and profanity replies do not count. Set `4` locally for a quick wind-down and closing test. |
| `BOT_HISTORY_LIMIT` | No | Maximum conversation entries kept for model context; defaults to `24` (about 12 exchanges). The 500-character per-message cap still applies. |
| `BOT_MAX_SESSIONS_PER_USER_PER_DAY` | No | Maximum bot sessions per user per Asia/Kolkata day; defaults to `5`. |
| `BOT_MIN_MESSAGE_INTERVAL_MS` | No | Minimum gap in milliseconds between accepted bot messages; defaults to `1500`. |
| `BOT_GLOBAL_DAILY_MODEL_CALLS` | No | Global model-call cap per Asia/Kolkata day; defaults to `500`. |
| `BOT_TIMEOUT_MS` | No | Total budget for the whole provider failover chain in milliseconds, including the first attempt, retry, fallback model and fallback provider; defaults to `25000`. |
| `BOT_ATTEMPT_TIMEOUT_MS` | No | Maximum time for a single model request in milliseconds; defaults to `10000`. |
| `BOT_SESSION_TTL_MINUTES` | No | In-memory bot session inactivity timeout in minutes; defaults to `30`. |
| `BOT_MAX_OUTPUT_TOKENS` | No | Maximum tokens per reply, including thinking tokens on Gemini 3/4 models; defaults to `1024`. |
| `BOT_TEMPERATURE` | No | Sampling temperature for model replies (`0` is deterministic); defaults to `0.6`. |
| `BOT_THINKING_LEVEL` | No | Thinking level for Gemini 3/4 models: `minimal`, `low`, `medium`, `high` or `xhigh`; defaults to `minimal`. Gemini 2.5 models keep using `thinkingBudget`. |
| `BOT_DEBUG` | No | Local-only debug logging for model calls; ignored when `NODE_ENV=production`. Defaults to `false`. |

`NO_THERI_API_URL` and `NO_THERI_TIMEOUT_MS` are no longer read. The NO THERI endpoint and timeout are hardcoded; if the old variables are still set in an existing deployment they are ignored. See [Third-party services](#third-party-services).

### Frontend (`frontend/.env`)

| Variable | Required | Purpose and defaults |
|---|---|---|
| `VITE_API_URL` | Yes | Base URL for the backend API and Socket.IO connection. No fallback default. |
| `VITE_VAPID_PUBLIC_KEY` | No (needed for push) | Public VAPID key used to create the browser push subscription; must match `VAPID_PUBLIC_KEY` in `backend/.env`. Push subscription sync fails if empty. |
| `VITE_GOOGLE_CLIENT_ID` | No | Google OAuth client ID. The Google button is hidden when this is empty. Defaults to empty. |
| `VITE_MAINTENANCE_MODE` | No | Build-time emergency display override. Only the exact string `true` enables it; when enabled at build time, the frontend shows the maintenance page to everyone, including admins, on all non-auth routes. Requires a rebuild/redeploy to change. Intended for backend outages only; use the admin dashboard for normal maintenance. Defaults to false. |

Never put secrets in `VITE_*` variables: Vite bundles them into the client-side JavaScript. Use local environment files and do not commit production secrets or credentials.

### College email domain

The `@gecskp.ac.in` restriction is hard-coded and is not configurable through environment variables. To use a different college domain, update all of the following and review the Google OAuth client configuration for your deployment:

- Backend constants `COLLEGE_EMAIL_DOMAIN` and `COLLEGE_HD` in `backend/src/utils/email.js`
- Backend user-facing/domain-check references in `backend/src/services/authService.js` and `backend/src/controllers/authController.js`
- Frontend validation and copy in `frontend/src/pages/Signup.jsx`, `frontend/src/pages/Login.jsx`, and `frontend/src/pages/TermsOfUse.jsx`
- Google hosted-domain hint `hd` in `frontend/src/services/google/googleIdentity.js`

## Maintenance mode

Maintenance mode is controlled at runtime from **Admin → Overview → Maintenance mode**. The setting is stored in the `appsettings` collection (singleton document with `key: "global"`), so it survives restarts and needs no redeploy.

- While it is on, non-admin API requests return `503` with `code: "MAINTENANCE"`, non-admin socket connections are refused, and new non-admin socket events are dropped and acknowledged with the same code.
- Login, signup, refresh, Google sign-in, password reset/verification, the public `GET /api/maintenance-status` endpoint, health checks and all admin routes stay reachable.
- Turning it on broadcasts `maintenance-updated`, clears non-admins from matchmaking, cancels pending friend-chat invites and disconnects non-admin sockets after a short grace period (`MAINTENANCE_GRACE_MS`). Active 1v1 chats are closed by the existing disconnect cleanup, so no conversations are orphaned.
- The status is cached in memory for only a few seconds and invalidated immediately on a toggle.
- The frontend polls the public status on load and every ~45 seconds. A single failed check fails open silently; after three consecutive failures it shows a separate **Can't reach the server** screen and keeps retrying automatically until the server answers.
- If the database read fails, the API **fails open** (maintenance off) and logs `[Maintenance]` errors, so a database outage cannot lock everyone out. Enforcement still applies as soon as a read succeeds.

**Emergency force-on:** setting `VITE_MAINTENANCE_MODE=true` at build time makes the frontend show the maintenance page to everyone, including admins, on all non-auth routes. It requires a rebuild/redeploy and is intended for backend outages only. Keep the auth/recovery routes reachable so the staff-login link still works; pair it with backend `MAINTENANCE_FORCE_ON=true` if server-side enforcement is needed.

**Recovery:** if the setting is stuck on, sign in as an admin and turn it off from the dashboard. If the dashboard is unreachable, clear the flag directly in MongoDB:

```js
db.appsettings.updateOne({ key: "global" }, { $set: { maintenanceEnabled: false } })
```

`MAINTENANCE_FORCE_ON=true` is an emergency force-on override: it wins over the database and blocks the dashboard toggle until the variable is removed and the backend is restarted.

## Admin accounts

There is no admin signup route, and `ADMIN_EMAIL` does not create or identify an admin account. Admin access is controlled by the `isAdmin` flag on a user document in MongoDB. Every admin API request is checked by backend middleware against the current `User.isAdmin` value in the database, so the frontend route guard is not the security boundary; banned accounts are also rejected at login.

To grant admin access to an existing account manually, use the account's stored email address (replace the example address first):

```js
db.users.updateOne(
  { email: "admin@example.com" },
  { $set: { isAdmin: true } }
)
```

Sign out and sign in again afterward so the frontend picks up the new admin flag. To revoke access, set `isAdmin` to `false`. Never commit real user data, real email addresses, or database credentials. `ADMIN_EMAIL` in `backend/.env` is used only as the recipient for new-report notification emails.

## VAPID keys

Generate a key pair with the `web-push` CLI installed in `backend`:

```bash
cd backend
npx web-push generate-vapid-keys
```

Put the keys in `backend/.env` as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, set `VAPID_EMAIL` to a contact email address or URL accepted by `web-push`, and put the same public key in `frontend/.env` as `VITE_VAPID_PUBLIC_KEY`.

## Scripts

| Folder | Command | What it does |
|---|---|---|
| `backend` | `npm run dev` | Starts the server with `node --watch src/server.js` |
| `backend` | `npm start` | Starts the server with `node src/server.js` |
| `backend` | `npm test` | Runs the backend tests |
| `backend` | `npm run migrate:friend-notify` | Runs the friend-online notification migration script |
| `frontend` | `npm run dev` | Starts the Vite dev server |
| `frontend` | `npm run build` | Builds the production bundle |
| `frontend` | `npm run lint` | Runs ESLint |

## Testing

Backend tests use the Node.js test runner and `mongodb-memory-server`, so no database setup is needed:

```bash
cd backend
npm test
```

The frontend has no test script. Use `npm run lint` and `npm run build` in `frontend` to check it.

## Deploying

- **Frontend:** deploy `frontend` to a static host. `frontend/vercel.json` rewrites all paths to `index.html` so client-side routes work on Vercel; configure equivalent SPA fallback behavior on other hosts. Set `VITE_API_URL` to your public backend URL, set `VITE_VAPID_PUBLIC_KEY`, and set any optional Vite variables at build time, because Vite bakes them into the bundle. Rebuild after changing them.
- **Backend:** install dependencies and run `npm start` with production environment variables set: `NODE_ENV=production`, database and JWT secrets, `MESSAGE_ENCRYPTION_KEY`, `CLIENT_ORIGIN` (your frontend origin), `APP_URL` (your frontend URL), Brevo, VAPID, and any optional services you enable. No backend deployment config is committed to this repository. Serve the backend over HTTPS so browser Web Push works in production.
- **Database:** point `MONGO_URI` at your MongoDB deployment and restrict network access appropriately. Keep `MESSAGE_ENCRYPTION_KEY` safe and unchanged; changing it makes previously stored message ciphertext unreadable.
- **Scheduled job:** the prime-time notifier runs inside the backend process. It sends at most once per IST day, at or after `PRIME_TIME_HOUR_IST` (default `20:00` IST) within `PRIME_TIME_CATCHUP_MINUTES` (default `60`), so the backend needs to be running around that time. Set `PRIME_TIME_ENABLED=false` to disable it.
- **Social metadata:** before deploying your own instance, update the `og:image` and `twitter:image` tags in `frontend/index.html` so they point to your own deployment URL and preview image file name (they currently use a hard-coded production URL for `/web-app-manifest-512x512.png`). Review the other static metadata in that file as well.

## Security notes

- Signup, password login, and Google login all enforce the `@gecskp.ac.in` domain on the backend. The domain is hard-coded; see [College email domain](#college-email-domain).
- Google ID tokens are verified server-side with `google-auth-library`; the client does not supply a trusted email.
- Passwords are hashed with bcrypt using 10 salt rounds.
- Access tokens are JWTs with a default 15-minute lifetime; refresh tokens are JWTs with a 7-day lifetime.
- Message text is validated, profanity-filtered, and encrypted server-side with AES-256-GCM using `MESSAGE_ENCRYPTION_KEY` before it is stored. The database stores ciphertext. Encryption is not end-to-end: the backend can decrypt stored messages, and admins can read reported conversations in the admin dashboard.
- Nicknames are checked for length, allowed characters, and profanity. If the external profanity service is unavailable, nickname validation logs a warning and falls back to the local check result.
- Admin routes require authentication and the admin middleware, which checks `User.isAdmin` in MongoDB for each request. Banned accounts are rejected at login.
- Express HTTP rate limiters apply to signup, login/Google login, reporting, profile, friend routes, GIF routes, maintenance status, and push settings. Socket.IO message and reaction events use in-memory per-user limits (30 messages per 10 seconds and 20 reactions per 10 seconds); these are not HTTP route limiters.
- Reported conversations are retained for admin review; other conversations are scheduled for deletion after they end. See [Data and privacy](#data-and-privacy).

## Third-party services

The app can contact the external services below. Optional integrations remain disabled or unconfigured until you set their environment variables, except the NO THERI nickname check described below. Each service processes requests under its own terms and privacy policy; review them before deploying.

### Brevo

Transactional email (verification and password-reset messages) is sent through Brevo's HTTP API using the `@getbrevo/brevo` package, configured by `BREVO_API_KEY` and `EMAIL_FROM`. Brevo receives recipient email addresses and the message content (including verification or reset links) needed to deliver email. New-report notification emails are sent to `ADMIN_EMAIL`.

### Google Sign-In

Optional. When `VITE_GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_ID` are configured, the browser loads Google Identity Services from `https://accounts.google.com/gsi/client` and sends the returned Google ID token to the backend. The backend verifies the token with `google-auth-library` and checks the college email domain. Google receives the sign-in request and provides account claims such as email, subject, and hosted-domain claim. No client secret, OAuth redirect flow, One Tap, or Google access tokens are involved.

### AI providers for Umesh bot

Optional and disabled by default. When the bot is enabled, recent conversation messages and the bot prompt are sent to Google Gemini (`https://generativelanguage.googleapis.com/v1beta`) and, if configured as primary or fallback, Groq (`https://api.groq.com/openai/v1/chat/completions`). Bot conversations are not saved in MongoDB; only a short in-memory history is kept and expires after inactivity (30 minutes by default). The selected AI provider processes those messages under its own terms and privacy policy; do not share personal details with the bot.

### Klipy GIF search

Optional. When `KLIPY_API_KEY` is configured, the backend calls the Klipy API at `https://api.klipy.com` for GIF search and trending results. Search terms are sent to Klipy, and the browser loads returned GIF media from Klipy media hosts (`static.klipy.com`, `static1.klipy.com`, `static2.klipy.com`). Without a key, GIF routes return `503`.

### DiceBear avatars

Avatars are loaded from `https://api.dicebear.com/7.x/adventurer/svg` using the user's avatar seed and selected options; the browser sends requests to DiceBear to render the avatar image.

### Google Fonts

Pages load the Sora and Inter font stylesheets from `https://fonts.googleapis.com`; the browser then requests the font files from Google's font delivery hosts.

### MongoDB

The backend connects to the MongoDB deployment configured by `MONGO_URI` and stores application data there (see [Data and privacy](#data-and-privacy)). If you use a hosted MongoDB provider, that provider processes data under its own terms and privacy policy.

### Web Push services

When a user enables notifications, the browser creates a push subscription through its browser push service. The backend sends push notifications only to endpoints whose hostnames match the built-in allowlist (`fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`) or operator-added suffixes in `PUSH_ALLOWED_ENDPOINT_HOSTS`. Notification title, body, and destination path pass through the push service and browser vendor under their terms.

### NO THERI Manglish profanity API

Nickname validation calls the community-run NO THERI service at `https://profanity.abhix.me/check`. The endpoint is hardcoded in `backend/src/utils/profanity.js` (`NO_THERI_URL`). This is an independent third-party service: G-Chat does not control it, and the service may be unmaintained, changed, rate-limited, or shut down at any time. No uptime guarantee, service-level agreement, endorsement, affiliation, or explicit permission from the operator is documented in this repository; verify that your use is permitted before deploying. No privacy policy for the service is included here, so consult the operator or the service's site for how it handles requests.

- **Data sent:** one HTTP `POST` with `Content-Type: application/json` and body `{"text":"<nickname>"}`. The only application data sent is the candidate nickname; no user ID, email address, or other account field is included. As with any network request, the service can also see standard connection metadata such as the source IP address.
- **When it is called:** only after the local English and custom Manglish checks pass during nickname validation (`PATCH /api/auth/nickname`). A locally detected term never triggers an external request. 1v1 message masking, thread message masking, GIF search checks, and bot input/output safety checks use the local filters only and never call this service.
- **Timeout and failure behavior:** the request has a fixed `4000` ms timeout. A timeout, network error, non-2xx status, invalid JSON, or a response without a boolean `contains_profanity` field logs a server-side warning with the failure reason only (never the nickname) and falls back to the local check result. Because local checks already passed before the external call, the nickname is accepted when those checks passed; a locally detected term still returns the normal `400` profanity message and never triggers an external request. When the API answers normally, `contains_profanity: true` rejects with that same `400` profanity message and `false` accepts.
- **Replacing or disabling:** edit `NO_THERI_URL` and `NO_THERI_TIMEOUT_MS` in `backend/src/utils/profanity.js`. A replacement endpoint must accept the same `{"text": ...}` POST body and return JSON with a boolean `contains_profanity` field. To disable the external layer, change `isProfane` so it returns after the local checks without calling `checkNoTheri`; the local English/Manglish filters keep working, but the external Manglish check is no longer performed.
- **Environment:** no environment variable controls this service. Production environment settings are not included in this repository and are unknown; `NO_THERI_API_URL` and `NO_THERI_TIMEOUT_MS` are ignored if they are still set.

### External links

The landing page links to an external Instagram profile. It is a normal navigation link and sends no application data unless the user chooses to open it.

## Data and privacy

- **Account data:** G-Chat stores account email addresses, nicknames, avatar settings and seeds, hashed passwords (bcrypt, 10 rounds) or Google sign-in data for Google-created accounts, admin and moderation flags, friend relationships, push subscription and pause settings, admin settings, and job-run records. Real names and email addresses are not shown to other users in chat.
- **Messages and reports:** message text is profanity-filtered and encrypted server-side with AES-256-GCM before storage. This is not end-to-end encryption: anyone with access to the server environment and `MESSAGE_ENCRYPTION_KEY` can decrypt stored messages. Admins can read reported conversations and review reports and feedback in the admin dashboard.
- **Retention:** unverified accounts are deleted after 5 minutes by an in-process timer (and on startup if older than 5 minutes), and verification tokens expire after 5 minutes. Ended 1v1 conversations are scheduled for deletion after 5 minutes unless reported. Reported conversations are retained for review; once a report is reviewed or dismissed, the conversation is scheduled for deletion after 7 days. Soft-deleted messages are purged after 30 days, except messages tied to pending reports. Campus Thread messages are purged after 72 hours, except those tied to pending reports or referenced by pending friend requests. Pending friend requests expire after 10 minutes for 1v1 chats and after 72 hours for thread-origin requests.
- **Bot data:** Umesh bot conversations are not stored in MongoDB. Only a short in-memory history is kept and expires after inactivity (30 minutes by default), while messages sent to the AI provider are processed by that provider as described above.
- **Sessions:** access tokens default to a 15-minute lifetime and refresh tokens to 7 days.
- **Third parties:** the services listed under [Third-party services](#third-party-services) receive the data needed for the features in use. Optional services remain disabled unless configured; the NO THERI nickname check is the exception because it runs during nickname validation after local checks pass. Operators running their own deployment are responsible for access controls, backups, and legal compliance for the data they store.

## Contributing

Issues and pull requests are welcome. Keep changes focused, follow the existing structure, and add or update backend tests when you change backend behavior. Do not include secrets, real user data, or production credentials in issues, screenshots, or commits. See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidelines, and report vulnerabilities privately as described in [SECURITY.md](SECURITY.md) rather than opening a public issue.

## License

Copyright (C) 2026 Abhishek S.

G-Chat is licensed under the GNU Affero General Public License v3.0 (`AGPL-3.0-only`). See [LICENSE](LICENSE) for the full license text.

The AGPL is a network copyleft license: if you run a modified version of G-Chat and let users interact with it over a network, you must offer those users the corresponding source code for your modified version. The full terms, including the source-offer requirements, are in [LICENSE](LICENSE).

The AGPL-3.0 license covers the source code. The project name, logo, and branding assets (the logo, favicon, and icon files under `frontend/public`) are not licensed for reuse; forks and deployments should use their own name and logo. See [BRANDING.md](BRANDING.md).

## Credits

Avatars: 'Adventurer' by Lisa Wischofsky, licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), rendered with DiceBear (https://www.dicebear.com)

## Author

Abhishek ([@abs004](https://github.com/abs004))