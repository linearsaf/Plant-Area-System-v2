CREATE INDEX sessions_expires_at_id_idx ON sessions (expires_at, id);
CREATE INDEX login_attempts_reset_at_key_idx ON login_attempts (reset_at, attempt_key);
