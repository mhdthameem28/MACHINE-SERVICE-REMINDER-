import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import firebaseFileConfig from '../../firebase-applet-config.json';

const envConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || '',
};

const resolvedConfig =
  envConfig.apiKey && envConfig.projectId
    ? envConfig
    : firebaseFileConfig;

let auth: Auth | null = null;
let googleAuthProvider: GoogleAuthProvider | null = null;

if (resolvedConfig?.apiKey && resolvedConfig?.projectId && resolvedConfig?.authDomain) {
  try {
    const app = getApps().length ? getApps()[0] : initializeApp(resolvedConfig);
    auth = getAuth(app);
    googleAuthProvider = new GoogleAuthProvider();
  } catch (err) {
    console.warn('Firebase client initialization skipped:', err);
    auth = null;
    googleAuthProvider = null;
  }
}

export { auth, googleAuthProvider };
