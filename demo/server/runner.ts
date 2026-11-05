import type { Command, Effect, WorkflowState } from "../../src/workflow.ts";
import { effectSucceeded, transition } from "../../src/workflow.ts";
import type { CommandResult, StartPayload } from "../shared/types.ts";
import { sealRequest } from "./definition.ts";

// Narrow adapter boundary keeps Cloudflare imports out of the DSL and allows replay tests.
export type Runtime = {
  doEffect: (name: string, callback: () => Promise<string>) => Promise<string>;
  doState: (
    name: string,
    callback: () => Promise<WorkflowState>,
  ) => Promise<WorkflowState>;
  waitForCommand: (name: string) => Promise<Command>;
  publish: (state: WorkflowState) => Promise<void>;
  execute: (effect: Effect) => Promise<void>;
  recordCommand: (id: string, result: CommandResult) => Promise<void>;
  now: () => string;
};

export async function runWorkflow(payload: StartPayload, runtime: Runtime) {
  let state = payload.initialState;
  let sequence = 0;
  while (state.status !== "completed") {
    const visit = state.visits.at(-1);
    if (!visit || visit.id !== state.currentVisitId)
      throw new Error("Invalid current visit");
    if (visit.status === "awaiting_effect") {
      const effect = visit.effect;
      if (!effect) throw new Error("Missing effect");
      const occurredAt = await runtime.doEffect(effect.id, async () => {
        await runtime.execute(effect);
        return runtime.now();
      });
      const result = effectSucceeded(sealRequest, state, {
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
      const result = transition(sealRequest, state, command);
      const next = result.state;
      state = await runtime.doState(`command-result:${sequence}`, async () => {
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
