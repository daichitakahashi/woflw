import type {
  Effect,
  RuntimeCommand,
  RuntimeDefinition,
  TransitionOptions,
  WorkflowState,
} from "../../src/workflow.ts";
import {
  effectSucceeded,
  inspect,
  transitionFromRuntime,
} from "../../src/workflow.ts";
import type { CommandResult, StartPayload } from "../shared/types.ts";

// Narrow adapter boundary keeps Cloudflare imports out of the DSL and allows replay tests.
export type Runtime = TransitionOptions & {
  doEffect: (name: string, callback: () => Promise<string>) => Promise<string>;
  doState: (
    name: string,
    callback: () => Promise<WorkflowState>,
  ) => Promise<WorkflowState>;
  waitForCommand: (name: string) => Promise<RuntimeCommand>;
  publish: (state: WorkflowState) => Promise<void>;
  execute: (effect: Effect, state: WorkflowState) => Promise<void>;
  recordCommand: (id: string, result: CommandResult) => Promise<void>;
  now: () => string;
};

export async function runWorkflow<C>(
  definition: RuntimeDefinition<C>,
  payload: StartPayload,
  runtime: Runtime,
) {
  let state = payload.initialState;
  let sequence = 0;
  while (state.status !== "completed") {
    const view = inspect(definition, state);
    if (view.status === "completed") return state;
    const visit = view.current.visit;
    if (view.status === "awaiting_effect") {
      const effect = view.pendingEffects[0];
      const occurredAt = await runtime.doEffect(effect.id, async () => {
        await runtime.execute(effect, state);
        return runtime.now();
      });
      const result = effectSucceeded(definition, state, {
        type: "effect_succeeded",
        commandId: `runtime:${effect.id}`,
        expectedVisitId: effect.visitId,
        effectId: effect.id,
        occurredAt,
      });
      if (result.type !== "accepted")
        throw new Error(`Effect acknowledgment rejected: ${result.reason}`);
      const next = result.state;
      state = await runtime.doState(
        `persist:${next.history.length}`,
        async () => {
          await runtime.publish(next);
          return next;
        },
      );
    } else {
      // Rejected commands still consume a unique event slot, so all waits replay identically.
      const command = await runtime.waitForCommand(
        `command:${sequence++}:${visit.id}`,
      );
      state = await runtime.doState(`command-result:${sequence}`, async () => {
        const result = transitionFromRuntime(
          definition,
          state,
          command,
          runtime,
        );
        const next = result.state;
        if (result.type === "accepted") await runtime.publish(next);
        await runtime.recordCommand(
          command.commandId,
          result.type === "accepted"
            ? { type: "accepted" }
            : { type: "rejected", reason: result.reason },
        );
        return next;
      });
    }
  }
  return state;
}
