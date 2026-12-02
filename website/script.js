import { signupUser, loginUser, logoutUser, monitorLogin } from "./auth.js";
import { saveTestData } from "./firestore-test.js";
import { db } from "./firebase.js";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";

const loginScreen = document.getElementById("loginScreen");
const appShell = document.getElementById("appShell");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const authError = document.getElementById("authError");
const authForm = document.getElementById("authForm");

let currentUser = null;
let currentTimers = [];

function toast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2500);
}

const titles = { home: "Overview", timers: "Set Timer Sync", settings: "Account" };
document.querySelectorAll("[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.dataset.page;
    document.querySelectorAll(".page").forEach((p) => p.classList.toggle("active", p.id === id));
    document.querySelectorAll("[data-page]").forEach((b) => b.classList.toggle("active", b.dataset.page === id));
    document.getElementById("crumb").textContent = titles[id] || "Overview";
  });
});

function renderTimers() {
  const list = document.getElementById("webTimersList");
  document.getElementById("statTimers").textContent = String(currentTimers.length);
  if (!list) return;
  list.innerHTML = "";
  if (!currentTimers.length) {
    list.innerHTML = '<div class="row"><b>No synced timers yet</b><span class="pill">Empty</span></div>';
    return;
  }
  currentTimers.forEach((t, idx) => {
    const row = document.createElement("div");
    row.className = "row";
    const info = document.createElement("div");
    const b = document.createElement("b");
    b.textContent = (t.domains || []).join(", ");
    const sm = document.createElement("small");
    sm.textContent = `${t.dailyLimitMinutes || 15} min daily limit`;
    info.append(b, sm);
    const del = document.createElement("button");
    del.className = "btn";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      currentTimers.splice(idx, 1);
      await persistUserTimers();
      renderTimers();
    });
    row.append(info, del);
    list.appendChild(row);
  });
}

async function persistUserTimers() {
  if (!currentUser) return;
  await setDoc(
    doc(db, "users", currentUser.uid),
    { siteTimers: currentTimers, updatedAt: serverTimestamp() },
    { merge: true }
  );
  document.getElementById("statSync").textContent = "Synced";
}

async function loadUserWorkspace(user) {
  document.getElementById("userBadge").textContent = `◉  ${user.email}`;
  document.getElementById("statEmail").textContent = user.email;
  document.getElementById("accountUid").textContent = user.uid;
  document.getElementById("accountEmail").textContent = user.email;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    const data = snap.exists() ? snap.data() : {};
    currentTimers = Array.isArray(data.siteTimers) ? data.siteTimers : [];
    document.getElementById("statSync").textContent = "Connected";
  } catch {
    currentTimers = [];
    document.getElementById("statSync").textContent = "Check rules";
  }
  renderTimers();
}

authForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  authError.textContent = "";
  try {
    await loginUser(emailInput.value.trim(), passwordInput.value);
    authForm.reset();
  } catch (error) {
    authError.textContent = error.message;
  }
});

document.getElementById("signupBtn")?.addEventListener("click", async () => {
  authError.textContent = "";
  try {
    await signupUser(emailInput.value.trim(), passwordInput.value);
    authForm.reset();
    toast("Account created successfully!");
  } catch (error) {
    authError.textContent = error.message;
  }
});

document.getElementById("testFirestoreBtn")?.addEventListener("click", async () => {
  try {
    const data = await saveTestData();
    document.getElementById("statSync").textContent = "Saved OK";
    toast(`Firestore saved for ${data?.email || currentUser?.email}`);
  } catch (error) {
    toast(error.message);
  }
});

document.getElementById("addWebTimerBtn")?.addEventListener("click", async () => {
  const dom = document.getElementById("webTimerDomain").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  const mins = Math.max(1, Math.min(1440, Number(document.getElementById("webTimerLimit").value || 15)));
  if (!dom) {
    toast("Enter a domain");
    return;
  }
  currentTimers.unshift({
    id: crypto.randomUUID(),
    name: dom,
    domains: [dom],
    dailyLimitMinutes: mins
  });
  document.getElementById("webTimerDomain").value = "";
  await persistUserTimers();
  renderTimers();
  toast("Saved to Firestore");
});

const handleLogout = async () => {
  await logoutUser();
  toast("Signed out");
};
document.getElementById("logoutBtn")?.addEventListener("click", handleLogout);
document.getElementById("settingsLogoutBtn")?.addEventListener("click", handleLogout);

monitorLogin(async (user) => {
  currentUser = user;
  if (user) {
    loginScreen.style.display = "none";
    appShell.style.display = "block";
    await loadUserWorkspace(user);
  } else {
    appShell.style.display = "none";
    loginScreen.style.display = "grid";
  }
});
