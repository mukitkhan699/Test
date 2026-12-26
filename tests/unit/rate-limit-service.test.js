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

// ---------------------------------------------------------------------------
// Rate limiting: counter accuracy and boundary conditions
// ---------------------------------------------------------------------------

test("local limiter counter increments accurately", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 3, message: "Too many" });
  const req = { ip: "127.0.0.1", path: "/test" };

  // Three requests should all be allowed
  for (let i = 0; i < 3; i++) {
    let nextCalled = false;
    const res = { set: () => {}, status: () => res, json: () => res };
    limiter(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true, `Request ${i + 1} should be allowed`);
  }

  // Fourth request should be rejected
  let nextCalled = false;
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  limiter(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);
});

test("local limiter boundary: exactly at max is allowed, max+1 is rejected", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 2, message: "Too many" });
  const req = { ip: "127.0.0.1", path: "/test" };

  // First two requests allowed
  for (let i = 0; i < 2; i++) {
    let nextCalled = false;
    limiter(req, { set: () => {}, status: () => ({}), json: () => ({}) }, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }

  // Third rejected
  let nextCalled = false;
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  limiter(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);
});

test("local limiter concurrent requests sharing a key are serialized", () => {
  const limiter = createLocalLimiter({ windowMs: 60000, max: 10, message: "Too many" });
  const req = { ip: "127.0.0.1", path: "/test" };

  // Simulate concurrent requests by calling middleware multiple times without
  // advancing time — each call should increment the counter
  let allowed = 0;
  for (let i = 0; i < 10; i++) {
    let nextCalled = false;
    limiter(req, { set: () => {}, status: () => ({}), json: () => ({}) }, () => { nextCalled = true; });
    if (nextCalled) allowed++;
  }
  assert.equal(allowed, 10);

  // 11th should be rejected
  let nextCalled = false;
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  limiter(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);
});

test("local limiter window expiration allows new requests after window", () => {
  const limiter = createLocalLimiter({ windowMs: 50, max: 1, message: "Too many" });
  const req = { ip: "127.0.0.1", path: "/test" };

  // First request allowed
  let nextCalled = false;
  limiter(req, { set: () => {}, status: () => ({}), json: () => ({}) }, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  // Second request immediately rejected (same window)
  let nextCalled2 = false;
  const res2 = {
    set: () => {},
    status: (code) => { res2.statusCode = code; return res2; },
    json: (body) => { res2.body = body; return res2; },
  };
  limiter(req, res2, () => { nextCalled2 = true; });
  assert.equal(nextCalled2, false);
  assert.equal(res2.statusCode, 429);

  // Wait for window to expire
  return new Promise((resolve) => {
    setTimeout(() => {
      let nextCalled3 = false;
      const res3 = {
        set: () => {},
        status: () => ({}),
        json: () => ({}),
      };
      limiter(req, res3, () => { nextCalled3 = true; });
      assert.equal(nextCalled3, true);
      resolve();
    }, 100);
  });
});

test("RateLimiter falls back to local limiter when database throws", async () => {
  const failingPool = {
    query: async () => { throw new Error("DB connection failed"); },
  };
  const limiter = new RateLimiter({ windowMs: 60000, max: 2, message: "Too many", pool: failingPool });

  const req = { ip: "127.0.0.1", path: "/test" };

  // First two requests should go through local fallback
  for (let i = 0; i < 2; i++) {
    let nextCalled = false;
    const res = { set: () => {}, status: () => res, json: () => res };
    await limiter.middleware(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
  }

  // Third should be rejected via local fallback
  let nextCalled = false;
  const res = {
    set: () => {},
    status: (code) => { res.statusCode = code; return res; },
    json: (body) => { res.body = body; return res; },
  };
  await limiter.middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 429);

  limiter.destroy();
});
