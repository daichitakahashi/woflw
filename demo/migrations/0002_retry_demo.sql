ALTER TABLE instances ADD COLUMN fail_first_effect INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS demo_failures (
  instance_id TEXT NOT NULL,
  effect_id TEXT NOT NULL,
  PRIMARY KEY (instance_id, effect_id)
);
