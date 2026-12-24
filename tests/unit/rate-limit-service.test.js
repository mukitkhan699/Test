const test = require("node:test");
const assert = require("node:assert/strict");
const { RateLimiter, createLocalLimiter } = require("../../src/services/rate-limit-service");

test("RateLimiter constructor creates instance", () => {
  const mockPool = { query: async () => ({ rows: [{ count: 1 }] }) };
  const limiter = new RateLimiter({ windowMs: 60000, max: 10, pool: mockPool });
  assert.ok(limiter);
  assert.equal(limiter.windowMs, 60000);
  assert.equal(limiter.max, 10);
  limiter.destroy();
});

test("RateLimiter middleware allows requests under limit", async () => {
  const mockPool = {
    query: async () => ({ rows: [{ count: 1 }] }),
  };
  const limiter = new RateLimiter({ windowMs: 60000, max: 10, pool: mockPool });

  const req = { ip: "127.0.0.1", path: "/test" };
  const res = {
    set: () => {},
    status: () => res,
    json: () => res,
  };
  let nextCalled = false;
  const next = () => { nextCalled = true; };

  await limiter.middleware(req, res, next);
  assert.equal(nextCalled, true);
  limiter.destroy();
});

test("RateLimiter middleware rejects requests over limit", async () => {
  const mockPool = {
    query: async () => ({ rows: [{ count: 11 }] }),
  };
  const limiter = new RateLimiter({ windowMs: 60000, max: 10, pool: mockPool });

  const req = { ip: "127.0.0.1", path: "/test" };
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  let nextCalled = false;
  const next = () => { nextCalled = true; };

  await limiter.middleware(req, res, next);
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.error, "Too many requests");
  limiter.destroy();
});

test("createLocalLimiter creates middleware function", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 5, message: "Too many" });
  assert.equal(typeof limiter, "function");
});

test("local limiter allows requests under limit", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 5, message: "Too many" });

  const req = { ip: "127.0.0.1", path: "/test" };
  const res = {
    set: () => {},
    status: () => res,
    json: () => res,
  };
  let nextCalled = false;
  const next = () => { nextCalled = true; };

  limiter(req, res, next);
  assert.equal(nextCalled, true);
});

test("local limiter rejects requests over limit", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 1, message: "Too many" });

  const req = { ip: "127.0.0.1", path: "/test" };
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  let nextCalled = false;
  const next = () => { nextCalled = true; };

  // First request succeeds
  limiter(req, res, next);
  assert.equal(nextCalled, true);

  // Reset for second request
  nextCalled = false;
  const res2 = {
    set: () => {},
    status: (code) => { res2.statusCode = code; return res2; },
    json: (body) => { res2.body = body; return res2; },
  };
  const next2 = () => { nextCalled = true; };

  limiter(req, res2, next2);
  assert.equal(nextCalled, false);
  assert.equal(res2.statusCode, 429);
});

test("RateLimiter destroy stops cleanup timer", () => {
  const mockPool = { query: async () => ({ rows: [] }) };
  const limiter = new RateLimiter({ windowMs: 60000, max: 10, pool: mockPool });
  assert.ok(limiter._cleanupTimer);
  limiter.destroy();
  assert.equal(limiter._cleanupTimer, null);
});
