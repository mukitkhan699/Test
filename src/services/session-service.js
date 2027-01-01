const { withTransaction } = require("../database/transaction");
const sessionRepository = require("../repositories/session-repository");
const { randomToken, hashToken, timingSafeTokenEqual } = require("../utils/crypto");
const { SESSION_COOKIE_NAME, serializeCookie } = require("../utils/cookies");
const userRepository = require("../repositories/user-repository");

const absoluteLifetimeMs = () => Number(process.env.SESSION_ABSOLUTE_LIFETIME_MS || 24 * 60 * 60 * 1000);
const idleLifetimeMs = () => Number(process.env.SESSION_IDLE_LIFETIME_MS || 2 * 60 * 60 * 1000);

async function createSession(pool, options) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + absoluteLifetimeMs());
  const idleExpiresAt = new Date(now.getTime() + idleLifetimeMs());
  const id = randomToken(32);
  const csrfToken = randomToken(32);

  const record = await withTransaction(pool, async (client) => {
    if (options.sessionIdToRotate) {
      await sessionRepository.revokeSessionByHash(client, hashToken(options.sessionIdToRotate));
    }
    return sessionRepository.createSession(client, {
      userId: options.userId,
      sessionTokenHash: hashToken(id),
      csrfTokenHash: hashToken(csrfToken),
      ipAddress: options.ipAddress,
      userAgent: options.userAgent,
      expiresAt,
      idleExpiresAt,
    });
  });

  return {
    id,
    csrfToken,
    expiresAt: record.expires_at,
  };
}

async function validateSession(pool, sessionId) {
  if (!sessionId) return null;
  const session = await sessionRepository.findActiveSession(pool, hashToken(sessionId));
  if (!session) return null;

  const idleExpiresAt = new Date(Date.now() + idleLifetimeMs());
  await sessionRepository.refreshSessionActivity(pool, session.id, idleExpiresAt);
  const roles = await userRepository.getUserRoles(pool, session.user_id);

  return {
    sessionId,
    sessionDbId: session.id,
    csrfTokenHash: session.csrf_token_hash,
    expiresAt: session.expires_at,
    idleExpiresAt,
    user: {
      id: session.user_id,
      email: session.email,
      displayName: session.display_name,
      roles,
      account_status: session.account_status,
    },
  };
}

function isValidCsrfToken(token, storedCsrfTokenHash) {
  if (typeof token !== "string" || !token) return false;
  if (typeof storedCsrfTokenHash !== "string" || !storedCsrfTokenHash) return false;
  return timingSafeTokenEqual(hashToken(token), storedCsrfTokenHash);
}

async function rotateCsrfToken(pool, sessionDbId) {
  const csrfToken = randomToken(32);
  const updated = await sessionRepository.updateSessionCsrfHash(
    pool,
    sessionDbId,
    hashToken(csrfToken)
  );
  if (!updated) {
    const error = new Error("Session is no longer active");
    error.status = 401;
    throw error;
  }
  return csrfToken;
}

async function invalidateSession(pool, sessionId) {
  if (!sessionId) return;
  const session = await sessionRepository.findActiveSession(pool, hashToken(sessionId));
  if (session) {
    await sessionRepository.invalidateSession(pool, session.id);
  }
}

async function cleanupExpiredSessions(pool) {
  return sessionRepository.cleanupExpiredSessions(pool);
}

function serializeSessionCookie(sessionId, expiresAt) {
  return serializeCookie(SESSION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

module.exports = {
  SESSION_COOKIE_NAME,
  absoluteLifetimeMs,
  idleLifetimeMs,
  createSession,
  validateSession,
  isValidCsrfToken,
  rotateCsrfToken,
  invalidateSession,
  cleanupExpiredSessions,
  serializeSessionCookie,
};
