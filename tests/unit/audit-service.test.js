const test = require("node:test");
const assert = require("node:assert/strict");
const auditService = require("../../src/services/audit-service");

test("getRetentionPolicy is synchronous and returns retentionDays", () => {
  const result = auditService.getRetentionPolicy();
  // Must be a plain object, not a Promise (route does not await it)
  assert.equal(result instanceof Promise, false);
  assert.equal(typeof result, "object");
  assert.equal(result.retentionDays, 90);
  assert.equal(typeof result.description, "string");
  assert.equal(typeof result.note, "string");
});

test("getRetentionPolicy returns stable default retention days", () => {
  const first = auditService.getRetentionPolicy();
  const second = auditService.getRetentionPolicy();
  assert.deepEqual(first, second);
  assert.equal(first.retentionDays, auditService.DEFAULT_RETENTION_DAYS);
});
