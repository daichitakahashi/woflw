import * as v from "valibot";
import { sealRequest } from "../examples/seal-request.ts";
import type {
  AwaitingInputVisit,
  Command,
  Effect,
  HistoryEntry,
  Inspection,
  Json,
  StepId,
  TransitionResult,
  Visit,
  VisitReference,
  WorkflowState,
} from "./workflow.ts";
import {
  effectSucceeded,
  executeEffect,
  getHistory,
  start,
  transition,
  workflow,
} from "./workflow.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Expect<T extends true> = T;
export type SealSteps = Expect<
  Equal<StepId<typeof sealRequest>, "request" | "approval" | "completion">
>;
const metadata = {
  userId: "requester",
  commandId: "c",
  expectedVisitId: "visit:1",
  occurredAt: "2026-11-03T08:00:00.000Z",
};
sealRequest.complete("approval", {}, metadata);
sealRequest.complete("completion", { scannedDocumentKey: "scan" }, metadata);
const withoutUserId = {
  commandId: "c",
  expectedVisitId: "visit:1",
  occurredAt: metadata.occurredAt,
};
// @ts-expect-error business commands require a user ID
sealRequest.complete("approval", {}, withoutUserId);
// @ts-expect-error unknown step
sealRequest.complete("missing", {}, metadata);
// @ts-expect-error missing required field
sealRequest.complete("completion", {}, metadata);
// @ts-expect-error wrong step/input pair
sealRequest.complete("request", { scannedDocumentKey: "scan" }, metadata);
// @ts-expect-error wrong value type
sealRequest.complete("completion", { scannedDocumentKey: 1 }, metadata);

const transformed = workflow(({ step }) => ({
  name: "typed",
  steps: {
    transformed: step(
      v.pipe(
        v.string(),
        v.transform((value) => value.length),
      ),
      { effect: true },
    ),
  },
})).withHandlers<{ save: (value: number) => void }>({
  transformed: ({ input, context }) => {
    type Output = Expect<Equal<typeof input, number>>;
    const output: Output = true;
    context.save(input);
    // @ts-expect-error schema output is a number
    input.toUpperCase();
    // @ts-expect-error context is checked
    context.missing();
    void output;
  },
});
declare const state: WorkflowState;
start(transformed, "raw string", metadata);
// @ts-expect-error start takes schema input before transformation
start(transformed, 42, metadata);
transition(transformed, state, {
  ...metadata,
  type: "complete",
  stepId: "transformed",
  input: "raw",
});
transition(sealRequest, state, {
  ...metadata,
  type: "complete",
  stepId: "completion",
  // @ts-expect-error input must match the named step
  input: {},
});
transition(sealRequest, state, {
  ...metadata,
  type: "return",
  // @ts-expect-error return targets must exist
  target: "missing",
});
effectSucceeded(transformed, state, {
  ...withoutUserId,
  type: "effect_succeeded",
  effectId: "e",
});
// @ts-expect-error success notifications require an effect ID
effectSucceeded(transformed, state, {
  ...withoutUserId,
  type: "effect_succeeded",
});
// @ts-expect-error success notifications require a discriminator
effectSucceeded(transformed, state, { ...withoutUserId, effectId: "e" });
transformed.complete("transformed", "raw string", metadata);
// @ts-expect-error command accepts schema INPUT, not transformed output
transformed.complete("transformed", 42, metadata);
workflow(({ step }) => ({
  name: "async",
  steps: {
    // @ts-expect-error async schemas are excluded from the synchronous engine
    a: step(v.objectAsync({ value: v.string() })),
  },
}));
void executeEffect(
  sealRequest,
  {} as WorkflowState,
  // @ts-expect-error execution context must supply saveDocument
  {},
);

const variableStep: "request" | "completion" = Math.random()
  ? "request"
  : "completion";
// @ts-expect-error a union step ID cannot prove correspondence with this input
sealRequest.complete(variableStep, { scannedDocumentKey: "scan" }, metadata);

workflow(({ step }) => ({
  name: "inference",
  steps: {
    completion: step(
      v.object({ scannedDocumentKey: v.string() }),
      ({ input, context }) => {
        type Input = Expect<
          Equal<typeof input, { scannedDocumentKey: string }>
        >;
        type Context = Expect<Equal<typeof context, undefined>>;
        const checked: [Input, Context] = [true, true];
        void checked;
      },
    ),
  },
}));

const withoutTimestamp = {
  userId: "requester",
  commandId: "missing-time",
  expectedVisitId: "visit:1",
};
// @ts-expect-error timestamps are required on typed commands
sealRequest.complete("approval", {}, withoutTimestamp);
// @ts-expect-error timestamps are serialized strings, not Date objects
sealRequest.complete("approval", {}, { ...metadata, occurredAt: new Date() });

const shared = workflow(({ step }) => ({
  name: "shared",
  steps: {
    amount: step(
      v.object({
        value: v.pipe(
          v.string(),
          v.transform((value) => Number(value)),
        ),
      }),
      {
        effect: true,
        form: { value: { label: "金額", example: "100" } },
      },
    ),
    review: step(v.object({})),
  },
}));
shared.withHandlers<{ save: (value: number) => void }>({
  amount: ({ input, context }) => {
    type Output = Expect<Equal<typeof input, { value: number }>>;
    const checked: Output = true;
    context.save(input.value);
    // @ts-expect-error transformed handler input is a number
    context.save(input.value.toUpperCase());
    void checked;
  },
});
// @ts-expect-error all declared effects must have handlers
shared.withHandlers<undefined>({});
shared.withHandlers<undefined>({
  amount: () => {},
  // @ts-expect-error non-effect steps cannot register a handler
  review: () => {},
});
shared.return("amount", metadata, "修正");
// @ts-expect-error return targets are inferred from the definition
shared.return("missing", metadata);
const invalidForm = { form: { missing: { label: "存在しない項目" } } };
workflow(({ step }) => ({
  name: "invalid-form",
  steps: {
    // @ts-expect-error form keys must exist in the schema input
    only: step(v.object({ name: v.string() }), invalidForm),
  },
}));
const bound = shared.withHandlers<undefined>({ amount: () => {} });
bound.complete("amount", { value: "100" }, metadata);
// @ts-expect-error binding preserves schema INPUT types
bound.complete("amount", { value: 100 }, metadata);
// @ts-expect-error binding preserves step IDs
bound.complete("missing", {}, metadata);

// These functions are compiled, not executed. They verify correlated union members.
export function historyNarrowing(state: import("./workflow.ts").WorkflowState) {
  for (const event of getHistory(shared, state)) {
    const userId: string = event.userId;
    void userId;
    switch (event.type) {
      case "complete": {
        const input: Json = event.input;
        // @ts-expect-error accepted input is guaranteed, never undefined
        const missing: undefined = event.input;
        void [input, missing];
        break;
      }
      case "return": {
        const target: VisitReference = event.to;
        const input: undefined = event.input;
        // @ts-expect-error a return always has a destination
        const missing: null = event.to;
        void [target, input, missing];
        break;
      }
      case "effect_succeeded": {
        const target: VisitReference | null = event.to;
        const input: undefined = event.input;
        void [target, input];
        break;
      }
      default: {
        const exhaustive: never = event;
        void exhaustive;
      }
    }
  }
}
export function inspectionNarrowing(view: Inspection) {
  switch (view.status) {
    case "awaiting_input": {
      const inputAllowed: true = view.availableActions.complete;
      const visit: AwaitingInputVisit = view.current.visit;
      const effects: readonly [] = view.pendingEffects;
      void [inputAllowed, visit, effects];
      break;
    }
    case "awaiting_effect": {
      const effect: Effect = view.pendingEffects[0];
      const visitEffect: Effect = view.current.visit.effect;
      const input: Json = view.current.visit.input;
      const inputAllowed: false = view.availableActions.complete;
      const returns: readonly [] = view.availableActions.returnTo;
      void [effect, visitEffect, input, inputAllowed, returns];
      break;
    }
    case "completed": {
      const current: null = view.current;
      const effects: readonly [] = view.pendingEffects;
      void [current, effects];
      break;
    }
    default: {
      const exhaustive: never = view;
      void exhaustive;
    }
  }
}
export function stateNarrowing(
  state: WorkflowState,
  visit: Visit,
  result: TransitionResult,
) {
  if (state.status === "running") {
    const id: string = state.currentVisitId;
    void id;
  } else {
    const id: null = state.currentVisitId;
    void id;
  }
  if (visit.status === "awaiting_effect") {
    const effect: Effect = visit.effect;
    const input: Json = visit.input;
    void [effect, input];
  }
  if (visit.status === "completed") {
    const input: Json = visit.input;
    void input;
  }
  if (result.type === "rejected" && result.reason === "invalid_input") {
    const issues: readonly string[] = result.issues;
    void issues;
  }
}
// @ts-expect-error pending effects require both accepted input and a plan
const incompleteEffect: Visit = {
  id: "v",
  stepId: "s",
  status: "awaiting_effect",
};
// @ts-expect-error an input-waiting visit cannot contain submitted input
const prematureInput: Visit = {
  id: "v",
  stepId: "s",
  status: "awaiting_input",
  input: {},
};
// @ts-expect-error completed state cannot have a current visit
const invalidCompleted: WorkflowState = {
  workflowName: "w",
  status: "completed",
  currentVisitId: "v",
  visits: [],
  history: [],
};
// @ts-expect-error return history must identify a destination
const invalidReturn: HistoryEntry = {
  ...metadata,
  type: "return",
  nextVisitId: null,
};
// @ts-expect-error validation rejection requires issues
const invalidRejection: TransitionResult = {
  type: "rejected",
  state: invalidCompleted,
  reason: "invalid_input",
};
// @ts-expect-error workflow now takes its helpers callback directly
workflow();
void [
  incompleteEffect,
  prematureInput,
  invalidCompleted,
  invalidReturn,
  invalidRejection,
];
// @ts-expect-error handlers are now passed directly, not to a returned function
shared.withHandlers<undefined>();

const completionCommand = sealRequest.complete(
  "completion",
  { scannedDocumentKey: "scan" },
  metadata,
);
export type CompletionCommandType = Expect<
  Equal<typeof completionCommand.type, "complete">
>;
export type CompletionCommandStep = Expect<
  Equal<typeof completionCommand.stepId, "completion">
>;
export type CompletionCommandInput = Expect<
  Equal<typeof completionCommand.input, { scannedDocumentKey: string }>
>;
const returnCommand = shared.return("amount", metadata);
export type ReturnCommandTarget = Expect<
  Equal<typeof returnCommand.target, "amount">
>;
export type ReturnCommandType = Expect<
  Equal<typeof returnCommand.type, "return">
>;
const transformedCommand = transformed.complete(
  "transformed",
  "hello",
  metadata,
);
export type TransformedCommandInput = Expect<
  Equal<typeof transformedCommand.input, string>
>;
const boundCommand = bound.complete("amount", { value: "100" }, metadata);
export type BoundCommandInput = Expect<
  Equal<typeof boundCommand.input, { value: string }>
>;

export function commandNarrowing(command: Command<typeof sealRequest>) {
  if (command.type === "complete" && command.stepId === "completion") {
    const input: { scannedDocumentKey: string } = command.input;
    // @ts-expect-error input corresponds to completion, not request
    const documentKey: string = command.input.documentKey;
    void [input, documentKey];
  }
  if (command.type === "return") {
    const target: StepId<typeof sealRequest> = command.target;
    void target;
  }
}
const invalidCommand: Command<typeof sealRequest> = {
  ...metadata,
  type: "complete",
  stepId: "completion",
  // @ts-expect-error a stored typed command must preserve the step/input pair
  input: { documentKey: "doc" },
};
// @ts-expect-error raw execution is internal; use executeEffect
sealRequest.steps.completion.execute({}, {});
void invalidCommand;

shared.withHandlers<undefined>({
  amount: ({ inputs }) => {
    const latest = inputs.latest("amount");
    type Latest = Expect<Equal<typeof latest, { value: number } | undefined>>;
    const all = inputs.all("amount");
    const visitId: string | undefined = all[0]?.visitId;
    const value: number | undefined = all[0]?.input.value;
    // @ts-expect-error history uses schema OUTPUT, not INPUT
    const raw: string | undefined = latest?.value;
    // @ts-expect-error unknown step IDs cannot be referenced
    inputs.latest("missing");
    // @ts-expect-error all also checks the step ID
    inputs.all("missing");
    // @ts-expect-error a past input may not exist
    const required: { value: number } = latest;
    const checked: Latest = true;
    void [visitId, value, raw, required, checked];
  },
});
