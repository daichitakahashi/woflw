import { DatabaseSync } from "node:sqlite";
import type { WorkflowState } from "../../src/workflow.ts";
import type {
  EffectRun,
  InstanceDetail,
  InstanceSummary,
} from "../shared/types.ts";

const maxAttempts = 4;
type SummaryRow = { id: string; state: string; created_at: string };
type InstanceRow = SummaryRow & {
  initial_state: string;
  fail_first_effect: number;
  effects: string;
  revision: number;
  pending_effect: number;
  attempts: number;
};
type Instance = InstanceDetail & { revision: number; attempts: number };

function summary(row: SummaryRow): InstanceSummary {
  return {
    id: row.id,
    state: JSON.parse(row.state) as WorkflowState,
    createdAt: row.created_at,
  };
}

function instance(row: InstanceRow): Instance {
  const item = summary(row);
  const runtimeStatus =
    item.state.status === "completed"
      ? "complete"
      : row.pending_effect === 0
        ? "waiting"
        : row.attempts >= maxAttempts
          ? "errored"
          : "running";
  return {
    ...item,
    initialState: JSON.parse(row.initial_state) as WorkflowState,
    failFirstEffect: Boolean(row.fail_first_effect),
    effects: JSON.parse(row.effects) as EffectRun[],
    runtimeStatus,
    revision: row.revision,
    attempts: row.attempts,
  };
}

function hasEffect(state: WorkflowState) {
  return state.visits.at(-1)?.status === "awaiting_effect" ? 1 : 0;
}

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS instances (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      initial_state TEXT NOT NULL,
      state TEXT NOT NULL,
      fail_first_effect INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,
      effects TEXT NOT NULL DEFAULT '[]',
      pending_effect INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  const insert = db.prepare(`
    INSERT INTO instances
      (id, created_at, initial_state, state, fail_first_effect, pending_effect)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const read = db.prepare("SELECT * FROM instances WHERE id = ?");
  const list = db.prepare(`
    SELECT id, state, created_at FROM instances ORDER BY created_at DESC LIMIT 50
  `);
  const pending = db.prepare(`
    SELECT * FROM instances
    WHERE pending_effect = 1 AND attempts < ? AND retry_at <= ?
    ORDER BY retry_at, created_at LIMIT 1
  `);
  // State and effects commit together. The revision also protects concurrent HTTP requests.
  const update = db.prepare(`
    UPDATE instances
    SET state = ?, effects = ?, revision = revision + 1,
        pending_effect = ?, attempts = 0, retry_at = 0
    WHERE id = ? AND revision = ?
  `);
  const retry = db.prepare(`
    UPDATE instances SET attempts = attempts + 1, retry_at = ?
    WHERE id = ? AND revision = ? AND attempts = ?
  `);

  return {
    close: () => db.close(),
    create(
      id: string,
      state: WorkflowState,
      failFirstEffect: boolean,
      createdAt: string,
    ) {
      const snapshot = JSON.stringify(state);
      insert.run(
        id,
        createdAt,
        snapshot,
        snapshot,
        Number(failFirstEffect),
        hasEffect(state),
      );
    },
    read(id: string) {
      const row = read.get(id) as InstanceRow | undefined;
      return row ? instance(row) : undefined;
    },
    list() {
      return (list.all() as SummaryRow[]).map(summary);
    },
    pending(now: number) {
      const row = pending.get(maxAttempts, now) as InstanceRow | undefined;
      return row ? instance(row) : undefined;
    },
    commit(item: Instance, state: WorkflowState, effects = item.effects) {
      return (
        update.run(
          JSON.stringify(state),
          JSON.stringify(effects),
          hasEffect(state),
          item.id,
          item.revision,
        ).changes === 1
      );
    },
    retry(item: Instance, at: number) {
      retry.run(at, item.id, item.revision, item.attempts);
    },
  };
}

export type Store = ReturnType<typeof openStore>;
