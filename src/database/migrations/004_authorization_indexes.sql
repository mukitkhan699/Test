CREATE INDEX audit_logs_entity_idx
  ON audit_logs(entity_type, entity_id, created_at DESC);

CREATE INDEX user_roles_role_id_idx ON user_roles(role_id);
CREATE INDEX users_active_status_idx
  ON users(account_status) WHERE account_status = 'active';
