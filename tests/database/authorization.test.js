const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const adminRepository = require("../../src/repositories/admin-repository");
const authorization = require("../../src/services/authorization-service");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

async function resetAuthorizationRows() {
  await pool.query("DELETE FROM audit_logs");
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
}

async function createUser(email, roleSlug) {
  const user = await pool.query(
    `INSERT INTO users (email, display_name, account_status)
     VALUES ($1, $2, 'active')
     RETURNING id`,
    [email, email.split("@")[0]]
  );
  await pool.query(
    `INSERT INTO user_roles (user_id, role_id)
     SELECT $1, id FROM roles WHERE slug = $2`,
    [user.rows[0].id, roleSlug]
  );
  return user.rows[0].id;
}

test("admin role replacement and audit are persisted", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("admin@example.test", "administrator");
  const targetId = await createUser("editor@example.test", "reader");
  await adminRepository.replaceUserRoles(pool, {
    targetId,
    roleSlugs: ["editor"],
    actorId,
  });
  const target = await adminRepository.getUser(pool, targetId);
  assert.deepEqual(target.roles, ["editor"]);
  const audit = await pool.query(
    "SELECT action, metadata FROM audit_logs WHERE entity_id = $1",
    [targetId]
  );
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0].action, "role.changed");
});

test("self-escalation is rejected", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("admin-self@example.test", "administrator");
  await assert.rejects(
    adminRepository.replaceUserRoles(pool, {
      targetId: actorId,
      roleSlugs: ["administrator"],
      actorId,
    }),
    (error) => error.code === "SELF_ESCALATION"
  );
});

test("unknown role and empty role set are denied", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("admin-role@example.test", "administrator");
  const targetId = await createUser("reader-role@example.test", "reader");
  await assert.rejects(
    adminRepository.replaceUserRoles(pool, {
      targetId,
      roleSlugs: ["superadmin"],
      actorId,
    }),
    (error) => error.code === "UNKNOWN_ROLE"
  );
  await adminRepository.replaceUserRoles(pool, {
    targetId,
    roleSlugs: [],
    actorId,
  });
  const target = await adminRepository.getUser(pool, targetId);
  assert.deepEqual(target.roles, []);
});

test("last administrator cannot be suspended or demoted", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const adminId = await createUser("only-admin@example.test", "administrator");
  await assert.rejects(
    adminRepository.updateAccountStatus(pool, {
      targetId: adminId,
      status: "disabled",
      actorId: adminId,
    }),
    (error) => error.code === "LAST_ADMINISTRATOR"
  );
  await assert.rejects(
    adminRepository.replaceUserRoles(pool, {
      targetId: adminId,
      roleSlugs: ["reader"],
      actorId: adminId,
    }),
    (error) => error.code === "LAST_ADMINISTRATOR"
  );
});

test("account suspension invalidates sessions and is audited", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("admin-suspend@example.test", "administrator");
  const targetId = await createUser("target-suspend@example.test", "reader");
  await pool.query(
    `INSERT INTO sessions
      (user_id, session_token_hash, csrf_token_hash, expires_at, idle_expires_at)
     VALUES ($1, 'suspension-test-token', 'csrf-test-token',
             now() + interval '1 hour', now() + interval '30 minutes')`,
    [targetId]
  );
  await adminRepository.updateAccountStatus(pool, {
    targetId,
    status: "disabled",
    actorId,
  });
  const session = await pool.query(
    "SELECT revoked_at FROM sessions WHERE user_id = $1",
    [targetId]
  );
  assert.ok(session.rows[0].revoked_at);
  const audit = await pool.query(
    "SELECT action, metadata FROM audit_logs WHERE entity_id = $1",
    [targetId]
  );
  assert.equal(audit.rows[0].action, "account.suspended");
  assert.equal(JSON.stringify(audit.rows[0].metadata).includes("password"), false);
  assert.equal(JSON.stringify(audit.rows[0].metadata).includes("session"), false);
});

test("account reactivation is audited", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("admin-reactivate@example.test", "administrator");
  const targetId = await createUser("target-reactivate@example.test", "reader");
  await pool.query("UPDATE users SET account_status = 'disabled' WHERE id = $1", [targetId]);
  await adminRepository.updateAccountStatus(pool, {
    targetId,
    status: "active",
    actorId,
  });
  const audit = await pool.query(
    "SELECT action FROM audit_logs WHERE entity_id = $1",
    [targetId]
  );
  assert.equal(audit.rows[0].action, "account.reactivated");
});

test("database ownership helpers enforce draft and author boundaries", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const contributorId = await createUser("contributor@example.test", "contributor");
  const otherId = await createUser("other@example.test", "contributor");
  const article = await pool.query(
    `INSERT INTO articles (title, slug, body, author_id, status)
     VALUES ('Own Draft', 'own-draft', 'Body', $1, 'draft')
     RETURNING id, author_id, status`,
    [contributorId]
  );
  assert.equal(
    await authorization.canContributorMutateArticle(
      pool, contributorId, ["contributor"], article.rows[0].id
    ),
    true
  );
  assert.equal(
    await authorization.canContributorMutateArticle(
      pool, otherId, ["contributor"], article.rows[0].id
    ),
    false
  );
  await pool.query("UPDATE articles SET status = 'published', published_at = now() WHERE id = $1", [article.rows[0].id]);
  assert.equal(
    await authorization.canContributorMutateArticle(
      pool, contributorId, ["contributor"], article.rows[0].id
    ),
    false
  );
});

test("sensitive password and session values are absent from audit metadata", { skip: !testDatabaseUrl }, async () => {
  await resetAuthorizationRows();
  const actorId = await createUser("audit-admin@example.test", "administrator");
  const targetId = await createUser("audit-target@example.test", "reader");
  await adminRepository.replaceUserRoles(pool, {
    targetId,
    roleSlugs: ["contributor"],
    actorId,
  });
  const result = await pool.query("SELECT metadata FROM audit_logs");
  const serialized = JSON.stringify(result.rows);
  assert.equal(serialized.includes("password"), false);
  assert.equal(serialized.includes("csrf"), false);
  assert.equal(serialized.includes("session"), false);
});

test.after(async () => {
  if (pool) await pool.end();
});
