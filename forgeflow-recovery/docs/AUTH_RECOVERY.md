# Authentication Recovery & Independent Setup Guide

ForgeFlow supports **two independent authentication methods** (`src/middleware/auth.ts` and `src/context/AuthContext.tsx`):

1. **Built-in Email & Password Authentication** (100% self-hosted, zero external dependencies)
2. **Google Sign-In via Firebase Authentication** (optional)

---

## 1. Email & Password Authentication (Independent Mode)

Email/password sign-in works completely offline and outside Google AI Studio / Firebase:

- Password hashes use Node.js native `crypto.scryptSync` with per-user 16-byte random salts stored in `users.password_hash`.
- Login issues a 12-hour HMAC-SHA256 signed bearer token (`ff.<payload>.<sig>`) verified in `src/lib/security.ts` using `SESSION_SECRET`.
- **Important:** Always set a persistent `SESSION_SECRET` (at least 32 characters, e.g., `openssl rand -hex 32`) in `.env` when `NODE_ENV=production`. Otherwise the server refuses to start in production so sessions cannot silently break across restarts.

### If You Are Locked Out or Starting With an Empty `users` Table

1. **Empty database:** Open `/`, click **Claim Admin Password** on the login screen (`POST /api/auth/setup-admin`) to create the initial `admin` account.
2. **Existing database where admins only used Google Sign-In (`password_hash IS NULL`):**
   - If *no* active admin has a password set yet, the login screen automatically displays **Claim Admin Password** so an active admin can set a password (`setup-status` checks `password_hash IS NOT NULL`).
   - Otherwise, an existing admin can invite/reset passwords via **Settings → Users**, or you can set a new scrypt password hash directly in PostgreSQL if locked out.

---

## 2. Firebase Google OAuth (Optional)

### How ForgeFlow Uses Firebase
- **Frontend (`src/lib/firebase.ts`):** Uses client-side Firebase Auth (`signInWithPopup` with `GoogleAuthProvider`) to obtain a Firebase ID token.
- **Backend (`src/lib/firebase-admin.ts`, `src/middleware/auth.ts`):** Verifies the Firebase ID token using only `projectId` (via Google's public JWT certificates—no service-account private key JSON is required).
- **Access Control:** After verifying the Google token, ForgeFlow checks the PostgreSQL `users` table (`lower(email)` + `active = true`). Users not whitelisted in PostgreSQL are rejected with `403 Access Denied`.
- **Firestore:** Not used anywhere in ForgeFlow.

### Option A — Keep Existing Firebase Project on Your Own Domain
If you still control the Firebase project in Google Cloud / Firebase Console:
1. Open **Firebase Console → Authentication → Settings → Authorized domains**.
2. Add your self-hosted domain (e.g., `forgeflow.yourcompany.com` or `localhost` for local testing).
3. Put the client web config values into either:
   - `.env` (`FIREBASE_PROJECT_ID` + `VITE_FIREBASE_*`), **or**
   - `firebase-applet-config.json` (copied from `firebase-applet-config.example.json`).
4. Rebuild the frontend (`npm run build`) because `VITE_FIREBASE_*` and `firebase-applet-config.json` are bundled at Vite build time.

### Option B — Replace With a Brand-New Standalone Firebase Project
If the original AI Studio Firebase project is unavailable:
1. Create a free Firebase project at `https://console.firebase.google.com`.
2. Enable **Authentication → Sign-in method → Google**.
3. Add your domain under **Authorized domains**.
4. Register a **Web App** in Project Settings and copy the config into `firebase-applet-config.json` (or `VITE_FIREBASE_*` + `FIREBASE_PROJECT_ID` in `.env`).
5. Run `npm run build` and restart the server.
6. Note: User `uid` values are tied per Firebase project, while ForgeFlow matches returning users by **lowercase `email`** in PostgreSQL (`src/middleware/auth.ts`). If migrating to a new Firebase project, clear old `uid` values if needed (`UPDATE users SET uid = NULL;`) so the first Google sign-in under the new project re-binds each user's `uid` automatically.

### Option C — Disable Google OAuth Completely
Leave `FIREBASE_PROJECT_ID`, `VITE_FIREBASE_*`, and `firebase-applet-config.json` blank.
- Email/password login continues working normally.
- Google token verification returns `503 Google OAuth is not configured on this server. Please sign in with email and password.`
