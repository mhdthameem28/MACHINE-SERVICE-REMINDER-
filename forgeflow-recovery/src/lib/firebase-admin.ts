import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const projectId =
  process.env.FIREBASE_PROJECT_ID?.trim() || firebaseConfig.projectId?.trim() || '';

let adminAuth: Auth | null = null;

if (projectId) {
  if (!getApps().length) {
    initializeApp({ projectId });
  }
  adminAuth = getAuth();
} else {
  console.info(
    'Firebase projectId is not configured; Google OAuth sign-in is disabled and email/password auth remains active.'
  );
}

export { adminAuth };
