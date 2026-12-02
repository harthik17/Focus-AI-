// FocusGuard AI - Firebase Email/Password, Google Sign-In & Cloud Firestore sync for MV3
(function (global) {
  const FB = global.FocusGuardFirebase;
  const SESSION_KEY = "focusguard_fb_session";

  function readSession() {
    try {
      const raw = global.localStorage?.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    if (!session) {
      global.localStorage?.removeItem(SESSION_KEY);
      return null;
    }
    global.localStorage?.setItem(SESSION_KEY, JSON.stringify(session));
    return session;
  }

  function mapAuthError(msg) {
    const code = String(msg || "");
    if (code.includes("EMAIL_EXISTS")) return "An account with this email already exists.";
    if (code.includes("INVALID_LOGIN_CREDENTIALS") || code.includes("INVALID_PASSWORD") || code.includes("EMAIL_NOT_FOUND")) {
      return "Incorrect email or password.";
    }
    if (code.includes("WEAK_PASSWORD")) return "Password must be at least 6 characters.";
    if (code.includes("INVALID_EMAIL")) return "Enter a valid email address.";
    if (code.includes("TOO_MANY_ATTEMPTS_TRY_LATER")) return "Too many attempts. Try again later.";
    return code || "Firebase authentication failed.";
  }

  async function authRequest(endpoint, body) {
    const res = await fetch(`${FB.AUTH_BASE}/${endpoint}?key=${encodeURIComponent(FB.FIREBASE_CONFIG.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(mapAuthError(data.error?.message));
    }
    return data;
  }

  async function ensureValidIdToken() {
    const session = readSession();
    if (!session?.idToken) return null;
    if (session.expiresAt && Date.now() < session.expiresAt - 60000) {
      return session.idToken;
    }
    if (!session.refreshToken) return null;
    const res = await fetch(`${FB.TOKEN_BASE}/token?key=${encodeURIComponent(FB.FIREBASE_CONFIG.apiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(session.refreshToken)}`
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.id_token) {
      saveSession(null);
      return null;
    }
    const updated = saveSession({
      uid: data.user_id || session.uid,
      email: session.email,
      idToken: data.id_token,
      refreshToken: data.refresh_token || session.refreshToken,
      expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
    });
    return updated.idToken;
  }

  async function signupUser(email, password) {
    const data = await authRequest("accounts:signUp", {
      email,
      password,
      returnSecureToken: true
    });
    const session = saveSession({
      uid: data.localId,
      email: data.email,
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000
    });
    await saveWorkspaceDoc({
      email: session.email,
      createdAt: new Date().toISOString()
    }).catch(() => {});
    return session;
  }

  async function loginUser(email, password) {
    const data = await authRequest("accounts:signInWithPassword", {
      email,
      password,
      returnSecureToken: true
    });
    return saveSession({
      uid: data.localId,
      email: data.email,
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000
    });
  }

  function logoutUser() {
    saveSession(null);
  }

  async function restoreSession() {
    const session = readSession();
    if (!session) return null;
    const token = await ensureValidIdToken();
    if (!token) return null;
    try {
      const data = await authRequest("accounts:lookup", { idToken: token });
      const user = data.users?.[0];
      if (!user) {
        saveSession(null);
        return null;
      }
      return saveSession({ ...readSession(), uid: user.localId, email: user.email });
    } catch {
      saveSession(null);
      return null;
    }
  }

  async function saveWorkspaceDoc(patch) {
    const session = readSession();
    const token = await ensureValidIdToken();
    if (!session?.uid || !token) return null;

    const keys = Object.keys(patch || {});
    if (!keys.length) return null;
    const mask = keys.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join("&");
    const res = await fetch(`${FB.FIRESTORE_BASE}/users/${encodeURIComponent(session.uid)}?${mask}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ fields: FB.toFirestoreFields(patch) })
    });
    if (!res.ok) return null;
    return FB.fromFirestoreDoc(await res.json());
  }

  async function loadWorkspaceDoc() {
    const session = readSession();
    const token = await ensureValidIdToken();
    if (!session?.uid || !token) return null;

    const res = await fetch(`${FB.FIRESTORE_BASE}/users/${encodeURIComponent(session.uid)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;
    return FB.fromFirestoreDoc(await res.json());
  }

  async function appendActivityDoc(entry) {
    const session = readSession();
    const token = await ensureValidIdToken();
    if (!session?.uid || !token) return null;
    const res = await fetch(`${FB.FIRESTORE_BASE}/users/${encodeURIComponent(session.uid)}/activity`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        fields: FB.toFirestoreFields({
          event: String(entry.event || "clean"),
          domain: String(entry.domain || ""),
          count: Number(entry.count || 0),
          category: String(entry.category || "Mixed"),
          createdAt: entry.createdAt || new Date().toISOString()
        })
      })
    });
    return res.ok;
  }

  global.FocusGuardAuth = {
    getSession: readSession,
    signupUser,
    loginUser,
    logoutUser,
    restoreSession,
    saveWorkspaceDoc,
    loadWorkspaceDoc,
    appendActivityDoc
  };
})(typeof window !== "undefined" ? window : globalThis);
