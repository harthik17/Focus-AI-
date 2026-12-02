import { db, auth } from "./firebase.js";
import { doc, setDoc, getDoc, serverTimestamp } from "firebase/firestore";

export async function saveTestData() {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please log in first.");
  }
  const userRef = doc(db, "users", user.uid);
  await setDoc(
    userRef,
    {
      email: user.email,
      lastTest: serverTimestamp()
    },
    { merge: true }
  );
  const result = await getDoc(userRef);
  return result.data();
}
