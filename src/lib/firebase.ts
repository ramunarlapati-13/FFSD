import { initializeApp, getApps, getApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';

// Set these in a .env file at the project root:
// EXPO_PUBLIC_FIREBASE_API_KEY=...
// EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=...
// EXPO_PUBLIC_FIREBASE_PROJECT_ID=...
// EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET=...
// EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=...
// EXPO_PUBLIC_FIREBASE_APP_ID=...
// EXPO_PUBLIC_FIREBASE_DATABASE_URL=...
// EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID=... (optional)
const firebaseConfig = {
    apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
    storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
    databaseURL: process.env.EXPO_PUBLIC_FIREBASE_DATABASE_URL,
    ...(process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID
        ? { measurementId: process.env.EXPO_PUBLIC_FIREBASE_MEASUREMENT_ID }
        : {}),
};

// Security check: Never hardcode keys or bundle admin database secrets in client code.
const requiredKeys: Array<[keyof typeof firebaseConfig, string]> = [
    ['apiKey', 'EXPO_PUBLIC_FIREBASE_API_KEY'],
    ['authDomain', 'EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN'],
    ['projectId', 'EXPO_PUBLIC_FIREBASE_PROJECT_ID'],
    ['storageBucket', 'EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET'],
    ['messagingSenderId', 'EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID'],
    ['appId', 'EXPO_PUBLIC_FIREBASE_APP_ID'],
    ['databaseURL', 'EXPO_PUBLIC_FIREBASE_DATABASE_URL'],
];

const missingEnv = requiredKeys
    .filter(([configKey]) => !firebaseConfig[configKey])
    .map(([, envName]) => envName);

if (missingEnv.length > 0) {
    throw new Error(
        `MISSING_FIREBASE_CONFIG: Missing ${missingEnv.join(', ')} in your .env file.`
    );
}

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

// Use the explicit URL for the database to ensure regional connectivity
const globalAny: any = global;
if (!globalAny._rtdb) {
    globalAny._rtdb = getDatabase(app, firebaseConfig.databaseURL);
}

export const rtdb = globalAny._rtdb;
