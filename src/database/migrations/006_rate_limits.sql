CREATE TABLE rate_limits (
  key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);

CREATE INDEX rate_limits_window_start_idx ON rate_limits(window_start);

COMMENT ON TABLE rate_limits IS 'Distributed rate limit counters using fixed-window algorithm';
COMMENT ON COLUMN rate_limits.key IS 'Rate limit key (e.g., ip:path)';
COMMENT ON COLUMN rate_limits.window_start IS 'Start of the current fixed window';
COMMENT ON COLUMN rate_limits.count IS 'Request count within the window';