import type { Json, WorkflowState } from "../../src/workflow.ts";

export type StartPayload = {
  initialState: WorkflowState;
  failFirstEffect: boolean;
};
export type EffectRun = {
  effectId: string;
  stepId: string;
  input: Json;
  occurredAt: string;
};
export type InstanceSummary = {
  id: string;
  state: WorkflowState;
  createdAt: string;
};
export type InstanceDetail = InstanceSummary & {
  initialState: WorkflowState;
  failFirstEffect: boolean;
  runtimeStatus: string;
  effects: EffectRun[];
};
export type CommandResult =
  | { type: "accepted" }
  | { type: "rejected"; reason: string };
