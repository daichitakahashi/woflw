import { effectSucceeded, executeEffect } from "../../src/workflow.ts";
import { getDefinition } from "../server/definition.ts";
import type { EffectRun } from "../shared/types.ts";
import type { Store } from "./store.ts";

export async function runPendingEffect(store: Store) {
  const item = store.pending(Date.now());
  if (!item) return;
  const visit = item.state.visits.at(-1);
  const definition = getDefinition(item.state.workflowName);
  if (visit?.status !== "awaiting_effect" || !definition) {
    throw new Error("Invalid pending effect in SQLite");
  }
  const effect = visit.effect;
  try {
    if (
      item.failFirstEffect &&
      effect.visitId === "visit:1" &&
      item.attempts === 0
    ) {
      throw new Error("デモ: 初回の副作用を一度だけ失敗させました");
    }
    const records: EffectRun[] = [];
    const occurredAt = new Date().toISOString();
    await executeEffect(definition, item.state, {
      record: async (stepId, input) => {
        records.push({ effectId: effect.id, stepId, input, occurredAt });
      },
    });
    const result = effectSucceeded(definition, item.state, {
      type: "effect_succeeded",
      commandId: `runtime:${effect.id}`,
      expectedVisitId: effect.visitId,
      effectId: effect.id,
      occurredAt,
    });
    if (result.type === "rejected") throw new Error(result.reason);
    // The demo's only side effect is the SQLite record staged above.
    store.commit(item, result.state, [...item.effects, ...records]);
  } catch (error) {
    console.error(error);
    store.retry(item, Date.now() + 1000);
  }
}
