import type { Json, WorkflowState } from "../../src/workflow.ts";
import type {
  CommandResult,
  EffectRun,
  InstanceSummary,
} from "../shared/types.ts";

type Row = {
  id: string;
  state: string;
  initial_state: string;
  created_at: string;
  fail_first_effect: number;
};
export async function readInstance(db: D1Database, id: string) {
  const row = await db
    .prepare("SELECT * FROM instances WHERE id = ?")
    .bind(id)
    .first<Row>();
  if (!row) return null;
  return {
    id: row.id,
    state: JSON.parse(row.state) as WorkflowState,
    initialState: JSON.parse(row.initial_state) as WorkflowState,
    createdAt: row.created_at,
    failFirstEffect: Boolean(row.fail_first_effect),
  };
}
export async function listInstances(
  db: D1Database,
): Promise<InstanceSummary[]> {
  const rows = await db
    .prepare(
      "SELECT id, state, created_at FROM instances ORDER BY created_at DESC LIMIT 50",
    )
    .all<Row>();
  return rows.results.map((row) => ({
    id: row.id,
    state: JSON.parse(row.state) as WorkflowState,
    createdAt: row.created_at,
  }));
}
export async function publishState(
  db: D1Database,
  id: string,
  state: WorkflowState,
) {
  // Projections cannot move backwards if an old durable callback is retried.
  await db
    .prepare(
      "UPDATE instances SET state = ?, revision = ? WHERE id = ? AND revision <= ?",
    )
    .bind(JSON.stringify(state), state.history.length, id, state.history.length)
    .run();
}
export async function readEffects(
  db: D1Database,
  id: string,
): Promise<EffectRun[]> {
  const rows = await db
    .prepare(
      "SELECT effect_id, step_id, input, occurred_at FROM effect_runs WHERE instance_id = ? ORDER BY occurred_at, effect_id",
    )
    .bind(id)
    .all<{
      effect_id: string;
      step_id: string;
      input: string;
      occurred_at: string;
    }>();
  return rows.results.map((row) => ({
    effectId: row.effect_id,
    stepId: row.step_id,
    // Written only from validated effect inputs; restore the trusted JSON value.
    input: JSON.parse(row.input) as Json,
    occurredAt: row.occurred_at,
  }));
}
export async function recordCommand(
  db: D1Database,
  instanceId: string,
  commandId: string,
  result: CommandResult,
) {
  await db
    .prepare(
      "INSERT INTO command_results (instance_id, command_id, result) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    )
    .bind(instanceId, commandId, JSON.stringify(result))
    .run();
}
