async function createSession(client, record) {
  const result = await client.query(
    `INSERT INTO sessions
      (user_id, session_token_hash, ip_address, user_agent, csrf_token_hash,
       expires_at, idle_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, user_id, expires_at, idle_expires_at, created_at`,
    [
      record.userId,
      record.sessionTokenHash,
      record.ipAddress || null,
      record.userAgent,
      record.csrfTokenHash,
      record.expiresAt,
      record.idleExpiresAt,
    ]
  );
  return result.rows[0];
}

async function revokeSessionByHash(client, hash) {
  await client.query(
    `UPDATE sessions
     SET revoked_at = COALESCE(revoked_at, now()),
         idle_expires_at = LEAST(idle_expires_at, now())
     WHERE session_token_hash = $1`,
    [hash]
  );
}

async function findActiveSession(pool, sessionTokenHash) {
  const result = await pool.query(
    `SELECT s.id, s.user_id, s.session_token_hash, s.csrf_token_hash,
            s.created_at, s.expires_at, s.idle_expires_at, s.revoked_at,
            s.last_used_at,
            u.email, u.display_name, u.account_status, u.deleted_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.session_token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND s.idle_expires_at > now()
       AND u.deleted_at IS NULL
       AND u.account_status = 'active'
     LIMIT 1`,
    [sessionTokenHash]
  );
  return result.rows[0] || null;
}

async function updateSessionCsrfHash(pool, sessionId, csrfTokenHash) {
  const result = await pool.query(
    `UPDATE sessions
     SET csrf_token_hash = $2
     WHERE id = $1
       AND revoked_at IS NULL
       AND expires_at > now()
       AND idle_expires_at > now()
     RETURNING id`,
    [sessionId, csrfTokenHash]
  );
  return result.rowCount > 0;
}

async function refreshSessionActivity(pool, sessionId, idleExpiresAt) {
  await pool.query(
    `UPDATE sessions
     SET idle_expires_at = LEAST($2, expires_at),
         last_used_at = now()
     WHERE id = $1
       AND revoked_at IS NULL`,
    [sessionId, idleExpiresAt]
  );
}

async function invalidateSession(pool, sessionId) {
  await pool.query(
    `UPDATE sessions
     SET revoked_at = now(),
         idle_expires_at = LEAST(idle_expires_at, now())
     WHERE id = $1
       AND revoked_at IS NULL`,
    [sessionId]
  );
}

async function cleanupExpiredSessions(pool) {
  const result = await pool.query(
    `DELETE FROM sessions
     WHERE expires_at <= now()
        OR idle_expires_at <= now()
        OR revoked_at IS NOT NULL`
  );
  return result.rowCount;
}

module.exports = {
  createSession,
  revokeSessionByHash,
  findActiveSession,
  updateSessionCsrfHash,
  refreshSessionActivity,
  invalidateSession,
  cleanupExpiredSessions,
};
