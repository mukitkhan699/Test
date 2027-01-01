// ZUNARI Knowledge Hub — Authentication API client
// Vanilla JavaScript module for backend auth endpoints.
//
// Security notes:
// - Passwords are never stored in localStorage/sessionStorage.
// - Session cookies are HttpOnly and set by the backend; this module never
//   reads or writes the session cookie value.
// - CSRF token is held in memory only and sent via the x-csrf-token header.
//   After a reload it is restored from GET /me, which validates the
//   HttpOnly CSRF cookie against the active session's stored hash.
// - All error messages are generic to avoid account enumeration.

const API_BASE = ""; // Same-origin relative paths match backend routes.

// In-memory CSRF token. Populated after login or from /me response.
// Never persisted to localStorage/sessionStorage.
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

// The /me endpoint returns { status, user, csrfToken }. Consumers must use
// the nested user object rather than treating the wrapper as a user record.
export function unwrapUser(response) {
  if (!response || typeof response !== "object") return null;
  if (!response.user || typeof response.user !== "object") return null;
  return response.user;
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
  const attemptLogout = () => _json("POST", "/api/v1/auth/logout");

  try {
    // If the page was reloaded and no in-memory token is present yet,
    // bootstrap it from /me before attempting the protected logout.
    if (!csrfToken) await me();

    let data;
    try {
      data = await attemptLogout();
    } catch (error) {
      if (error && error.status === 403) {
        // A stale token from another tab/reload can be refreshed once from
        // the session-bound /me response, then logout is retried.
        await me();
        data = await attemptLogout();
      } else {
        throw error;
      }
    }
    csrfToken = null;
    return data;
  } catch (error) {
    if (error && (error.status === 401 || error.status === 404)) {
      // The session is already expired or authentication is disabled;
      // there is nothing left to revoke.
      csrfToken = null;
      return { status: "logged_out" };
    }
    // Missing/invalid CSRF (403), network failures, and server errors must
    // propagate so the UI can report that logout did not complete.
    throw error;
  }
}

async function me() {
  try {
    const data = await _json("GET", "/api/v1/auth/me");
    if (data && data.csrfToken) {
      await _setCsrfToken(data.csrfToken);
    }
    return data;
  } catch (error) {
    if (error && (error.status === 401 || error.status === 404)) {
      await _setCsrfToken(null);
    }
    throw error;
  }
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
  unwrapUser,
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
