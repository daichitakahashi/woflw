CREATE TABLE IF NOT EXISTS instances (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  initial_state TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS effect_runs (
  instance_id TEXT NOT NULL,
  effect_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  input TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (instance_id, effect_id)
);
CREATE TABLE IF NOT EXISTS command_results (
  instance_id TEXT NOT NULL,
  command_id TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (instance_id, command_id)
);
