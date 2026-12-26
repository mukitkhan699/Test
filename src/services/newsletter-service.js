const { withTransaction } = require("../database/transaction");
const { randomToken, hashToken } = require("../utils/crypto");
const { normalizeEmail } = require("../utils/validation");

const VERIFICATION_TTL_MS = 60 * 60 * 1000; // 1 hour
const VALID_TABLES = new Set(["newsletter_subscribers"]);

class NewsletterError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function validateTable(table) {
  if (table !== "newsletter_subscribers") {
    const error = new Error("Invalid table");
    error.code = "INVALID_TABLE";
    error.status = 500;
    throw error;
  }
}

async function subscribe(pool, { email }) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) {
    const error = new Error("Invalid email address");
    error.code = "INVALID_EMAIL";
    error.status = 400;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    // Check if subscriber already exists
    const existing = await client.query(
      `SELECT id, email, subscription_status, verification_status
       FROM newsletter_subscribers
       WHERE email = $1
       LIMIT 1`,
      [normalizedEmail]
    );

    if (existing.rowCount > 0) {
      const subscriber = existing.rows[0];
      // If already subscribed and verified, no action needed (idempotent)
      if (
        subscriber.subscription_status === "subscribed" &&
        subscriber.verification_status === "verified"
      ) {
        return { subscriber, created: false, alreadySubscribed: true };
      }

      // Reactivate a previously unsubscribed subscriber
      await client.query(
        `UPDATE newsletter_subscribers
         SET subscription_status = 'pending',
             verification_status = 'unverified',
             verification_token_hash = NULL,
             verified_at = NULL,
             unsubscribed_at = NULL,
             updated_at = now()
         WHERE id = $1`,
        [subscriber.id]
      );

      const plainToken = randomToken(32);
      const tokenHash = hashToken(plainToken);
      const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);

      await client.query(
        `UPDATE newsletter_subscribers
         SET verification_token_hash = $1,
             expires_at = $2,
             updated_at = now()
         WHERE id = $3`,
        [tokenHash, expiresAt, subscriber.id]
      );

      return {
        subscriber: { ...subscriber, subscription_status: "pending" },
        created: false,
        alreadySubscribed: false,
        plainToken,
      };
    }

    // New subscriber
    const plainToken = randomToken(32);
    const tokenHash = hashToken(plainToken);
    const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);

    let result = await client.query(
      `INSERT INTO newsletter_subscribers
        (email, subscription_status, verification_status,
         verification_token_hash, expires_at)
       VALUES ($1, 'pending', 'unverified', $2, $3)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, subscription_status, verification_status,
                 subscribed_at, verified_at, unsubscribed_at, updated_at`,
      [normalizedEmail, tokenHash, expiresAt]
    );

    if (result.rowCount === 0) {
      // Another concurrent request created this subscriber first.
      // Return the existing record without overwriting its verification state.
      const existing = await client.query(
        `SELECT id, email, subscription_status, verification_status
         FROM newsletter_subscribers
         WHERE email = $1
         LIMIT 1`,
        [normalizedEmail]
      );
      return {
        subscriber: existing.rows[0],
        created: false,
        alreadySubscribed: true,
      };
    }

    return {
      subscriber: result.rows[0],
      created: true,
      alreadySubscribed: false,
      plainToken,
    };
  });
}

async function unsubscribe(pool, { email, token }) {
  if (email) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail) {
      const error = new Error("Invalid email address");
      error.code = "INVALID_EMAIL";
      error.status = 400;
      throw error;
    }

    return withTransaction(pool, async (client) => {
      const result = await client.query(
        `SELECT id, subscription_status
         FROM newsletter_subscribers
         WHERE email = $1
         LIMIT 1`,
        [normalizedEmail]
      );

      if (result.rowCount === 0) {
        // Generic response to prevent enumeration
        return { unsubscribed: false, notFound: true };
      }

      const subscriber = result.rows[0];
      if (subscriber.subscription_status === "unsubscribed") {
        return { unsubscribed: false, alreadyUnsubscribed: true };
      }

      await client.query(
        `UPDATE newsletter_subscribers
         SET subscription_status = 'unsubscribed',
             unsubscribed_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [subscriber.id]
      );

      return { unsubscribed: true, subscriberId: subscriber.id };
    });
  }

  if (token) {
    const tokenHash = hashToken(token);
    return withTransaction(pool, async (client) => {
      const result = await client.query(
        `SELECT id, email, subscription_status
         FROM newsletter_subscribers
         WHERE verification_token_hash = $1
           AND verification_status = 'unverified'
           AND subscription_status != 'unsubscribed'
         LIMIT 1`,
        [tokenHash]
      );

      if (result.rowCount === 0) {
        return { unsubscribed: false, notFound: true };
      }

      const subscriber = result.rows[0];
      await client.query(
        `UPDATE newsletter_subscribers
         SET subscription_status = 'unsubscribed',
             unsubscribed_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [subscriber.id]
      );

      return { unsubscribed: true, subscriberId: subscriber.id };
    });
  }

  const error = new Error("Email or token is required");
  error.code = "MISSING_IDENTIFIER";
  error.status = 400;
  throw error;
}

async function verifyEmail(pool, { token }) {
  const tokenHash = hashToken(token);

  return withTransaction(pool, async (client) => {
    const result = await client.query(
      `SELECT id, email, verification_status, subscription_status
       FROM newsletter_subscribers
       WHERE verification_token_hash = $1
         AND verification_status = 'unverified'
       LIMIT 1`,
      [tokenHash]
    );

    if (result.rowCount === 0) {
      const error = new Error("Invalid or expired verification token");
      error.code = "TOKEN_INVALID";
      error.status = 404;
      throw error;
    }

    const subscriber = result.rows[0];

    await client.query(
      `UPDATE newsletter_subscribers
       SET verification_status = 'verified',
           verified_at = now(),
           subscription_status = 'subscribed',
           updated_at = now()
       WHERE id = $1`,
      [subscriber.id]
    );

    return { subscriberId: subscriber.id, email: subscriber.email };
  });
}

async function listSubscribers(pool, { limit = 50, offset = 0, status } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  if (status) {
    conditions.push(`subscription_status = $${paramIndex}`);
    params.push(status);
    paramIndex++;
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM newsletter_subscribers ${where}`,
    params
  );
  const total = Number(countResult.rows[0].total);

  const result = await pool.query(
    `SELECT id, email, subscription_status, verification_status,
            subscribed_at, verified_at, unsubscribed_at, updated_at
     FROM newsletter_subscribers ${where}
     ORDER BY subscribed_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...params, safeLimit, safeOffset]
  );

  return {
    subscribers: result.rows,
    pagination: { limit: safeLimit, offset: safeOffset, total },
  };
}

async function updateSubscriberStatus(pool, { subscriberId, status, actorId }) {
  const validStatuses = new Set(["subscribed", "unsubscribed"]);
  if (!validStatuses.has(status)) {
    const error = new Error("Invalid status");
    error.code = "INVALID_STATUS";
    error.status = 400;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      `SELECT id, email, subscription_status
       FROM newsletter_subscribers
       WHERE id = $1
       LIMIT 1`,
      [subscriberId]
    );

    if (existing.rowCount === 0) {
      const error = new Error("Subscriber not found");
      error.code = "SUBSCRIBER_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    const previousStatus = existing.rows[0].subscription_status;
    if (previousStatus === status) {
      return { subscriber: existing.rows[0], changed: false };
    }

    const updateFields = [`subscription_status = $1`, `updated_at = now()`];
    const params = [status];

    if (status === "unsubscribed") {
      updateFields.push(`unsubscribed_at = now()`);
    } else if (status === "subscribed") {
      updateFields.push(`unsubscribed_at = NULL`);
    }

    await client.query(
      `UPDATE newsletter_subscribers
       SET ${updateFields.join(", ")}
       WHERE id = $2`,
      [status, subscriberId]
    );

    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, $2, 'newsletter_subscriber', $3, $4, $5, $6)`,
      [
        actorId,
        `newsletter.${status}`,
        subscriberId,
        JSON.stringify({
          previousStatus,
          newStatus: status,
          email: existing.rows[0].email,
        }),
        null,
        null,
      ]
    );

    const updated = await client.query(
      `SELECT id, email, subscription_status, verification_status,
              subscribed_at, verified_at, unsubscribed_at, updated_at
       FROM newsletter_subscribers
       WHERE id = $1`,
      [subscriberId]
    );

    return { subscriber: updated.rows[0], changed: true, previousStatus };
  });
}

async function getSubscriberCount(pool) {
  const result = await pool.query(
    `SELECT subscription_status, COUNT(*)::int AS count
     FROM newsletter_subscribers
     GROUP BY subscription_status`
  );
  const counts = {};
  for (const row of result.rows) {
    counts[row.subscription_status] = row.count;
  }
  return {
    subscribed: counts.subscribed || 0,
    pending: counts.pending || 0,
    unsubscribed: counts.unsubscribed || 0,
    total: (counts.subscribed || 0) + (counts.pending || 0) + (counts.unsubscribed || 0),
  };
}

module.exports = {
  NewsletterError,
  subscribe,
  unsubscribe,
  verifyEmail,
  listSubscribers,
  updateSubscriberStatus,
  getSubscriberCount,
};
