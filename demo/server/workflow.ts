import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import type { RuntimeCommand, WorkflowState } from "../../src/workflow.ts";
import { executeEffect } from "../../src/workflow.ts";
import type { StartPayload } from "../shared/types.ts";
import { demoAuthorization, getDefinition } from "./definition.ts";
import { runWorkflow } from "./runner.ts";
import { publishState, recordCommand } from "./store.ts";

export class SealRequestWorkflow extends WorkflowEntrypoint<Env, StartPayload> {
  async run(event: WorkflowEvent<StartPayload>, step: WorkflowStep) {
    const definition = getDefinition(event.payload.initialState.workflowName);
    if (!definition) throw new Error("Unknown workflow");
    return runWorkflow(definition, event.payload, {
      ...demoAuthorization,
      doEffect: (name, callback) =>
        step.do(
          name,
          { retries: { limit: 3, delay: "2 seconds", backoff: "constant" } },
          callback,
        ),
      doState: async (name, callback) =>
        JSON.parse(
          await step.do(name, async () => JSON.stringify(await callback())),
        ) as WorkflowState,
      waitForCommand: async (name) => {
        const event = await step.waitForEvent<{ command: string }>(name, {
          type: "command",
          timeout: "365 days",
        });
        return JSON.parse(event.payload.command) as RuntimeCommand;
      },
      publish: (state) => publishState(this.env.DB, event.instanceId, state),
      recordCommand: (commandId, result) =>
        recordCommand(this.env.DB, event.instanceId, commandId, result),
      now: () => new Date().toISOString(),
      execute: async (effect, state) => {
        if (event.payload.failFirstEffect && effect.visitId === "visit:1") {
          const first = await this.env.DB.prepare(
            "INSERT INTO demo_failures (instance_id, effect_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
          )
            .bind(event.instanceId, effect.id)
            .run();
          if (first.meta.changes === 1)
            throw new Error(
              "デモ: 初回の副作用を一度だけ失敗させました。自動再試行します。",
            );
        }
        await executeEffect(definition, state, {
          record: async (stepId, input) => {
            await this.env.DB.prepare(
              "INSERT INTO effect_runs (instance_id, effect_id, step_id, input, occurred_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
            )
              .bind(
                event.instanceId,
                effect.id,
                stepId,
                JSON.stringify(input),
                new Date().toISOString(),
              )
              .run();
          },
        });
      },
    });
  }
}
