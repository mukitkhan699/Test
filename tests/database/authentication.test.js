const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const auth = require("../../src/services/auth-service");
const password = require("../../src/utils/password");

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const pool = testDatabaseUrl ? new Pool({ connectionString: testDatabaseUrl }) : null;

async function resetAuthRows() {
  await pool.query("DELETE FROM sessions");
  await pool.query("DELETE FROM article_workflow_events");
  await pool.query("DELETE FROM article_revisions");
  await pool.query("DELETE FROM articles");
  await pool.query("DELETE FROM pdf_documents");
  await pool.query("DELETE FROM media");
  await pool.query("DELETE FROM user_roles");
  await pool.query("DELETE FROM users");
}

test("successful registration assigns only Reader", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  const user = await auth.register(pool, {
    email: "reader@example.test",
    displayName: "Reader One",
    password: "Correct-Horse9-Battery",
  });
  assert.deepEqual(user.roles, ["reader"]);
  assert.equal(user.status, "registered");
});

test("duplicate registration is generic and fails", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  await auth.register(pool, {
    email: "duplicate@example.test",
    displayName: "Reader One",
    password: "Correct-Horse9-Battery",
  });
  await assert.rejects(
    auth.register(pool, {
      email: "duplicate@example.test",
      displayName: "Attempted Privilege Escalation",
      password: "Another-Strong9-Password",
      role: "administrator",
    }),
    (error) => error.code === "REGISTRATION_UNAVAILABLE"
  );
});

test("invalid email and weak password are rejected", { skip: !testDatabaseUrl }, async () => {
  await assert.rejects(
    auth.register(pool, {
      email: "not-an-email",
      displayName: "Reader",
      password: "Correct-Horse9-Battery",
    }),
    (error) => error.code === "INVALID_EMAIL"
  );
  await assert.rejects(
    auth.register(pool, {
      email: "weak@example.test",
      displayName: "Reader",
      password: "weak",
    }),
    (error) => error.code === "WEAK_PASSWORD"
  );
});

test("password is stored hashed and plaintext is absent", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  const plaintext = "Correct-Horse9-Battery";
  await auth.register(pool, {
    email: "hash@example.test",
    displayName: "Hash Reader",
    password: plaintext,
  });
  const result = await pool.query(
    "SELECT password_hash FROM users WHERE email = 'hash@example.test'"
  );
  assert.match(result.rows[0].password_hash, /^\$argon2id\$/);
  assert.notEqual(result.rows[0].password_hash, plaintext);
  assert.equal(password.verifyPassword(plaintext, result.rows[0].password_hash), true);
});

test("credential verification succeeds and incorrect credentials fail generically", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  await auth.register(pool, {
    email: "login@example.test",
    displayName: "Login Reader",
    password: "Correct-Horse9-Battery",
  });
  const user = await auth.verifyCredentials(pool, {
    email: "login@example.test",
    password: "Correct-Horse9-Battery",
  });
  assert.deepEqual(user.roles, ["reader"]);

  await assert.rejects(
    auth.verifyCredentials(pool, {
      email: "login@example.test",
      password: "Wrong-Password9!",
    }),
    (error) => error.code === "INVALID_CREDENTIALS"
  );
  await assert.rejects(
    auth.verifyCredentials(pool, {
      email: "missing@example.test",
      password: "Correct-Horse9-Battery",
    }),
    (error) => error.code === "INVALID_CREDENTIALS"
  );
});

test("role escalation and SQL injection inputs cannot change account privileges", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  await assert.rejects(
    auth.register(pool, {
      email: "attacker@example.test' OR 1=1 --",
      displayName: "Attacker",
      password: "Correct-Horse9-Battery",
      role: "administrator",
    }),
    (error) => error.code === "INVALID_EMAIL"
  );
  await resetAuthRows();
  const user = await auth.register(pool, {
    email: "safe@example.test",
    displayName: "Safe Reader",
    password: "Correct-Horse9-Battery",
    role: "administrator",
  });
  assert.deepEqual(user.roles, ["reader"]);
});

test("disabled account cannot authenticate", { skip: !testDatabaseUrl }, async () => {
  await resetAuthRows();
  await auth.register(pool, {
    email: "disabled@example.test",
    displayName: "Disabled Reader",
    password: "Correct-Horse9-Battery",
  });
  await pool.query(
    "UPDATE users SET account_status = 'disabled' WHERE email = 'disabled@example.test'"
  );
  await assert.rejects(
    auth.verifyCredentials(pool, {
      email: "disabled@example.test",
      password: "Correct-Horse9-Battery",
    }),
    (error) => error.code === "INVALID_CREDENTIALS"
  );
});

test.after(async () => {
  if (pool) await pool.end();
});
