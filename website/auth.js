import { auth, db } from "./firebase.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "firebase/auth";
import { doc, setDoc, serverTimestamp } from "firebase/firestore";

// SIGNUP
export async function signupUser(email, password) {
  try {
    const result = await createUserWithEmailAndPassword(auth, email, password);
    await setDoc(
      doc(db, "users", result.user.uid),
      { email: result.user.email, createdAt: serverTimestamp() },
      { merge: true }
    );
    return result.user;
  } catch (error) {
    throw new Error(error.message);
  }
}

// LOGIN
export async function loginUser(email, password) {
  try {
    const result = await signInWithEmailAndPassword(auth, email, password);
    return result.user;
  } catch (error) {
    throw new Error(error.message);
  }
}

// LOGOUT
export async function logoutUser() {
  await signOut(auth);
}

// AUTHENTICATION STATE
export function monitorLogin(callback) {
  return onAuthStateChanged(auth, callback);
}
