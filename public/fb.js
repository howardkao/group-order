// Firebase setup shared by both pages. Config comes from Hosting's reserved URL, so nothing is hardcoded.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import { getFirestore } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

export * from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
export { signInAnonymously, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';

const config = await fetch('/__/firebase/init.json').then((r) => r.json());
export const app = initializeApp(config);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Resolves once Firebase knows whether this browser already has a signed-in user.
export const currentUser = () => new Promise((resolve) => {
  const off = onAuthStateChanged(auth, (u) => { off(); resolve(u); });
});
