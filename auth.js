// ZUNARI Knowledge Hub — Authentication API client
// Vanilla JavaScript module for backend auth endpoints.
//
// Security notes:
// - Passwords are never stored in localStorage/sessionStorage.
// - Session cookies are HttpOnly and set by the backend; this module never
//   reads or writes the session cookie value.
// - CSRF token is held in memory only and sent via the x-csrf-token header.
// - All error messages are generic to avoid account enumeration.

const API_BASE = ""; // Same-origin relative paths match backend routes.

// In-memory CSRF token. Populated after login or from /me response.
// Not persisted to storage.
let csrfToken = null;

async function _json(method, path, body) {
  const headers = { "Content-Type": "application/json" };
  if (csrfToken) headers["x-csrf-token"] = csrfToken;
  const init = { method, headers, credentials: "same-origin" };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await fetch(`${API_BASE}${path}`, init);
  let data;
  try {
    data = await response.json();
  } catch (_error) {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.error || "Request failed");
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

async function _setCsrfToken(token) {
  csrfToken = token || null;
}

async function register({ email, displayName, password }) {
  return _json("POST", "/api/v1/auth/register", {
    email,
    displayName,
    password,
  });
}

async function login({ email, password }) {
  const data = await _json("POST", "/api/v1/auth/login", {
    email,
    password,
  });
  if (data.csrfToken) {
    await _setCsrfToken(data.csrfToken);
  }
  return data;
}

async function logout() {
  try {
    await _json("POST", "/api/v1/auth/logout");
  } finally {
    await _setCsrfToken(null);
  }
}

async function me() {
  const data = await _json("GET", "/api/v1/auth/me");
  return data;
}

async function requestPasswordReset({ email }) {
  return _json("POST", "/api/v1/auth/password-reset/request", { email });
}

async function confirmPasswordReset({ token, password }) {
  return _json("POST", "/api/v1/auth/password-reset/confirm", {
    token,
    password,
  });
}

async function requestVerifyEmail({ email }) {
  return _json("POST", "/api/v1/auth/verify-email/request", { email });
}

async function confirmVerifyEmail({ token }) {
  return _json("POST", "/api/v1/auth/verify-email/confirm", { token });
}

async function getCsrfToken() {
  return csrfToken;
}

const auth = {
  register,
  login,
  logout,
  me,
  requestPasswordReset,
  confirmPasswordReset,
  requestVerifyEmail,
  confirmVerifyEmail,
  getCsrfToken,
};

// Expose for both module imports and classic script access.
if (typeof window !== "undefined") {
  window.zunariAuth = auth;
}

export { auth };
export default auth;
export {
  register,
  login,
  logout,
  me,
  requestPasswordReset,
  confirmPasswordReset,
  requestVerifyEmail,
  confirmVerifyEmail,
  getCsrfToken,
};
