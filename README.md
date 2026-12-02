# FocusGuard AI — Chrome Extension + Firebase Web App

FocusGuard AI is a Manifest V3 Chrome extension paired with a Vite + Firebase web application (`focus-ai-7951e`). All authentication and user workspace data are stored in Firebase (Authentication + Cloud Firestore).

## Project structure

```text
FocusGuard-AI-Chrome-Extension/
├── extension/
│   ├── manifest.json
│   ├── icon.png
│   ├── firebase.js
│   ├── auth.js
│   ├── db.js
│   ├── background.js
│   ├── content.js
│   ├── sidepanel.html
│   ├── sidepanel.css
│   └── sidepanel.js
├── website/
│   ├── index.html
│   ├── style.css
│   ├── script.js
│   ├── firebase.js
│   ├── auth.js
│   ├── firestore-test.js
│   ├── vercel.json
│   ├── package.json
│   └── .env.local
└── backend/               # Legacy local Express starter (optional/unused by extension)
```

## Firebase Setup (Required)

1. **Authentication → Sign-in method**:
   - Enable **Email/Password**.
   - Enable **Google**.
2. **Authentication → Settings → Authorized domains**:
   - Ensure `localhost` and your deployed Vercel domain (`*.vercel.app` / custom domain) are listed.
3. **Firestore Database → Rules**:
   ```text
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{userId} {
         allow read, write: if request.auth != null && request.auth.uid == userId;
         match /{document=**} {
           allow read, write: if request.auth != null && request.auth.uid == userId;
         }
       }
     }
   }
   ```

> **Security:** Never put Firebase Admin SDK service-account private keys in `extension/`, `website/`, or Git. If a private key was shared, revoke/delete that key in **Firebase Console → Project settings → Service accounts** and generate a new one only for private server use.

## Deploy `website/` to Vercel

1. Local test & build:
   ```powershell
   cd website
   npm install
   npm run dev      # http://localhost:5173
   npm run build    # outputs website/dist/
   ```
2. On **Vercel**:
   - Import the repository and set **Root Directory** to `website` (`vercel.json` is already configured for Vite).
   - Add environment variables (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_DATABASE_URL`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`).
   - Deploy and add your Vercel URL to **Firebase Console → Authentication → Settings → Authorized domains**.

## Load & Package `extension/` for Chrome Web Store

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select `extension/`.
2. For Chrome Web Store submission, zip the contents of `extension/` (`manifest.json` at the root of the ZIP).
