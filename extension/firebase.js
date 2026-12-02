// FocusGuard AI - Firebase REST client for Chrome Extension MV3 (no remote CDN scripts)
(function (global) {
  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyCkdfWydaxVTrQaTHB3XG5F2zGChRbQzU4",
    authDomain: "focus-ai-7951e.firebaseapp.com",
    databaseURL: "https://focus-ai-7951e-default-rtdb.firebaseio.com",
    projectId: "focus-ai-7951e",
    storageBucket: "focus-ai-7951e.firebasestorage.app",
    messagingSenderId: "973358536396",
    appId: "1:973358536396:web:9f4a018116767f69725469"
  };

  const AUTH_BASE = "https://identitytoolkit.googleapis.com/v1";
  const TOKEN_BASE = "https://securetoken.googleapis.com/v1";
  const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_CONFIG.projectId}/databases/(default)/documents`;
  const RTDB_BASE = FIREBASE_CONFIG.databaseURL;

  function toFirestoreValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === "boolean") return { booleanValue: val };
    if (typeof val === "number") {
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (typeof val === "string") return { stringValue: val };
    if (Array.isArray(val)) {
      return { arrayValue: { values: val.map(toFirestoreValue) } };
    }
    if (typeof val === "object") {
      const fields = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) fields[k] = toFirestoreValue(v);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  function fromFirestoreValue(node) {
    if (!node || typeof node !== "object") return null;
    if ("nullValue" in node) return null;
    if ("booleanValue" in node) return Boolean(node.booleanValue);
    if ("integerValue" in node) return Number(node.integerValue);
    if ("doubleValue" in node) return Number(node.doubleValue);
    if ("stringValue" in node) return node.stringValue;
    if ("timestampValue" in node) return node.timestampValue;
    if ("arrayValue" in node) {
      return (node.arrayValue?.values || []).map(fromFirestoreValue);
    }
    if ("mapValue" in node) {
      const out = {};
      for (const [k, v] of Object.entries(node.mapValue?.fields || {})) {
        out[k] = fromFirestoreValue(v);
      }
      return out;
    }
    return null;
  }

  function toFirestoreFields(obj) {
    const fields = {};
    for (const [k, v] of Object.entries(obj || {})) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return fields;
  }

  function fromFirestoreDoc(docJson) {
    const out = {};
    for (const [k, v] of Object.entries(docJson?.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }

  global.FocusGuardFirebase = {
    FIREBASE_CONFIG,
    AUTH_BASE,
    TOKEN_BASE,
    FIRESTORE_BASE,
    RTDB_BASE,
    toFirestoreFields,
    fromFirestoreDoc
  };
})(typeof window !== "undefined" ? window : globalThis);
