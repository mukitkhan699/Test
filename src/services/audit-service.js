const { withTransaction } = require("../database/transaction");

const DEFAULT_EXPORT_LIMIT = 1000;
const MAX_EXPORT_LIMIT = 5000;
const DEFAULT_RETENTION_DAYS = 90;

class AuditError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function exportAuditLogs(pool, {
  limit = DEFAULT_EXPORT_LIMIT,
  offset = 0,
  startDate,
  endDate,
  action,
  entityType,
  actorId,
}) {
  const safeLimit = Math.min(Math.max(Number(limit) || DEFAULT_EXPORT_LIMIT, 1), MAX_EXPORT_LIMIT);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (startDate) {
    conditions.push(`created_at >= $${paramIndex}`);
    params.push(startDate);
    paramIndex++;
  }

  if (endDate) {
    conditions.push(`created_at <= $${paramIndex}`);
    params.push(endDate);
    paramIndex++;
  }

  if (action) {
    conditions.push(`action = $${paramIndex}`);
    params.push(action);
    paramIndex++;
  }

  if (entityType) {
    conditions.push(`entity_type = $${paramIndex}`);
    params.push(entityType);
    paramIndex++;
  }

  if (actorId) {
    conditions.push(`acting_user_id = $${paramIndex}`);
    params.push(actorId);
    paramIndex++;
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM audit_logs ${where}`,
    params
  );
  const total = Number(countResult.rows[0].total);

  const result = await pool.query(
    `SELECT id, acting_user_id, action, entity_type, entity_id,
            metadata, ip_address, user_agent, created_at
     FROM audit_logs ${where}
     ORDER BY created_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...params, safeLimit, safeOffset]
  );

  return {
    logs: result.rows,
    pagination: { limit: safeLimit, offset: safeOffset, total },
  };
}

async function getAuditStats(pool, {
  startDate,
  endDate,
  action,
  entityType,
  actorId,
} = {}) {
  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (startDate) {
    conditions.push(`created_at >= $${paramIndex}`);
    params.push(startDate);
    paramIndex++;
  }

  if (endDate) {
    conditions.push(`created_at <= $${paramIndex}`);
    params.push(endDate);
    paramIndex++;
  }

  if (action) {
    conditions.push(`action = $${paramIndex}`);
    params.push(action);
    paramIndex++;
  }

  if (entityType) {
    conditions.push(`entity_type = $${paramIndex}`);
    params.push(entityType);
    paramIndex++;
  }

  if (actorId) {
    conditions.push(`acting_user_id = $${paramIndex}`);
    params.push(actorId);
    paramIndex++;
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const result = await pool.query(
    `SELECT action, COUNT(*)::int AS count
     FROM audit_logs ${where}
     GROUP BY action
     ORDER BY count DESC`
  );

  const byAction = {};
  let total = 0;
  for (const row of result.rows) {
    byAction[row.action] = row.count;
    total += row.count;
  }

  const recentResult = await pool.query(
    `SELECT id, acting_user_id, action, entity_type, entity_id, created_at
     FROM audit_logs ${where}
     ORDER BY created_at DESC
     LIMIT 10`,
    params
  );

  return {
    total,
    byAction,
    recent: recentResult.rows,
  };
}

async function cleanupExpiredAuditLogs(pool, retentionDays = DEFAULT_RETENTION_DAYS) {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  const result = await pool.query(
    `DELETE FROM audit_logs
     WHERE created_at < $1
     RETURNING id`,
    [cutoff]
  );

    return { deletedCount: result.rowCount, cutoff };
}

async function getRetentionPolicy() {
  return {
    retentionDays: DEFAULT_RETENTION_DAYS,
    description: "Audit logs are retained for 90 days by default. Older logs are cleaned up periodically.",
    note: "Retention policy can be adjusted by changing DEFAULT_RETENTION_DAYS.",
  };
}

module.exports = {
  AuditError,
  DEFAULT_EXPORT_LIMIT,
  MAX_EXPORT_LIMIT,
  DEFAULT_RETENTION_DAYS,
  exportAuditLogs,
  getAuditStats,
  cleanupExpiredAuditLogs,
  getRetentionPolicy,
};
