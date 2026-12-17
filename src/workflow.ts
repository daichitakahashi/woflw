import * as v from "valibot";
import type { RuntimeDefinition, Schema } from "./definition.ts";
import { stepExecution } from "./execution.ts";
import { inspect } from "./inspect.ts";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type {
  Definition,
  Field,
  InputHistory,
  PastInput,
  RuntimeDefinition,
  Step,
  StepId,
  WorkflowDescription,
} from "./definition.ts";
export { workflow } from "./definition.ts";
export type {
  HistoryEvent,
  Inspection,
  StepReference,
  VisitReference,
} from "./inspect.ts";
export { getHistory, inspect } from "./inspect.ts";

type EventMetadata = {
  readonly commandId: string;
  readonly expectedVisitId: string;
  /** Supplied by the runtime; UTC ISO 8601 with millisecond precision. */
  readonly occurredAt: string;
};
export type Metadata = EventMetadata & {
  /** Identity supplied by the caller after authentication. */
  readonly userId: string;
};
export type AuthorizeStep = (operation: {
  readonly userId: string;
  readonly assignee: string;
  readonly workflowName: string;
  readonly stepId: string;
  readonly action: RuntimeCommand["type"];
}) => boolean;
export type TransitionOptions = { readonly authorize?: AuthorizeStep };
type WorkflowSchemas = {
  readonly steps: Record<string, { readonly input: Schema }>;
};
export type CompleteCommand<
  D extends WorkflowSchemas,
  K extends Extract<keyof D["steps"], string> = Extract<
    keyof D["steps"],
    string
  >,
> = {
  [P in K]: Metadata & {
    readonly type: "complete";
    readonly stepId: P;
    readonly input: v.InferInput<D["steps"][P]["input"]>;
  };
}[K];
export type ReturnCommand<K extends string = string> = Metadata & {
  readonly type: "return";
  readonly target: K;
  readonly reason?: string | undefined;
};
/** Statically checked commands; transition still validates them at runtime. */
export type Command<D extends WorkflowSchemas> =
  | CompleteCommand<D>
  | ReturnCommand<Extract<keyof D["steps"], string>>;
/** Transport-level shape. Input is untrusted until transition validates it. */
export type RuntimeCommand = Metadata &
  (
    | {
        readonly type: "complete";
        readonly stepId: string;
        readonly input: unknown;
      }
    | {
        readonly type: "return";
        readonly target: string;
        readonly reason?: string | undefined;
      }
  );
export type EffectSuccess = EventMetadata & {
  readonly type: "effect_succeeded";
  readonly effectId: string;
};
export type Effect = {
  readonly id: string;
  readonly stepId: string;
  readonly visitId: string;
  readonly handler: "onComplete";
  readonly input: Json;
};
type VisitIdentity = { readonly id: string; readonly stepId: string };
export type AwaitingInputVisit = VisitIdentity & {
  readonly status: "awaiting_input";
  readonly input?: never;
  readonly effect?: never;
};
export type AwaitingEffectVisit = VisitIdentity & {
  readonly status: "awaiting_effect";
  readonly input: Json;
  readonly effect: Effect;
};
export type CompletedVisit = VisitIdentity & {
  readonly status: "completed";
  readonly input: Json;
  readonly effect?: Effect;
};
export type ReturnedVisit = VisitIdentity & {
  readonly status: "returned";
  readonly input?: never;
  readonly effect?: never;
};
export type Visit =
  | AwaitingInputVisit
  | AwaitingEffectVisit
  | CompletedVisit
  | ReturnedVisit;
export type HistoryEntry = Metadata &
  (
    | {
        readonly type: "complete";
        readonly nextVisitId: string | null;
        readonly reason?: never;
      }
    | {
        readonly type: "return";
        readonly nextVisitId: string;
        readonly reason?: string;
      }
    | {
        readonly type: "effect_succeeded";
        readonly nextVisitId: string | null;
        readonly reason?: never;
      }
  );
type StateData = {
  readonly workflowName: string;
  readonly visits: readonly Visit[];
  readonly history: readonly HistoryEntry[];
};
export type WorkflowState = StateData &
  (
    | { readonly status: "running"; readonly currentVisitId: string }
    | { readonly status: "completed"; readonly currentVisitId: null }
  );
export type RejectionReason =
  | "invalid_command"
  | "wrong_workflow"
  | "duplicate_command"
  | "workflow_completed"
  | "stale_visit"
  | "wrong_step"
  | "forbidden"
  | "invalid_input"
  | "non_json_input"
  | "effect_pending"
  | "unknown_step"
  | "not_past_step"
  | "no_pending_effect"
  | "wrong_effect";
export type RejectedTransition = {
  readonly type: "rejected";
  readonly state: WorkflowState;
} & (
  | { readonly reason: "invalid_input"; readonly issues: readonly string[] }
  | {
      readonly reason: Exclude<RejectionReason, "invalid_input">;
      readonly issues?: never;
    }
);
export type TransitionResult =
  | {
      readonly type: "accepted";
      readonly state: WorkflowState;
      readonly effects: readonly Effect[];
    }
  | RejectedTransition;

function firstStepId<C>(definition: RuntimeDefinition<C>): string {
  const first = definition.order[0];
  if (first === undefined) throw new Error("Workflow has no steps");
  return first;
}

export function initialState<C>(
  definition: RuntimeDefinition<C>,
): Extract<WorkflowState, { status: "running" }> {
  const visit: Visit = {
    id: "visit:1",
    stepId: firstStepId(definition),
    status: "awaiting_input",
  };
  return {
    workflowName: definition.name,
    status: "running",
    currentVisitId: visit.id,
    visits: [visit],
    history: [],
  };
}

/** Object keys have no static order. The first schema is checked at runtime. */
export function start<D extends RuntimeDefinition<never>>(
  definition: D,
  input: CompleteCommand<NoInfer<D>>["input"],
  metadata: Omit<Metadata, "expectedVisitId">,
  options?: TransitionOptions,
): TransitionResult {
  return startFromRuntime(definition, input, metadata, options);
}

/** Validate untrusted input against the first step before creating an instance. */
export function startFromRuntime<C>(
  definition: RuntimeDefinition<C>,
  input: unknown,
  metadata: Omit<Metadata, "expectedVisitId">,
  options?: TransitionOptions,
): TransitionResult {
  const state = initialState(definition);
  return transitionFromRuntime(
    definition,
    state,
    {
      ...metadata,
      type: "complete",
      stepId: firstStepId(definition),
      input,
      expectedVisitId: state.currentVisitId,
    },
    options,
  );
}

const id = v.pipe(v.string(), v.minLength(1));
const timestamp = v.pipe(
  v.string(),
  v.isoTimestamp(),
  v.check((value) => {
    const milliseconds = Date.parse(value);
    return (
      Number.isFinite(milliseconds) &&
      new Date(milliseconds).toISOString() === value
    );
  }, "Expected a valid UTC timestamp in YYYY-MM-DDTHH:mm:ss.sssZ format"),
);
const metadata = { commandId: id, occurredAt: timestamp };
const businessMetadata = { ...metadata, userId: id };
const completeFields = {
  ...businessMetadata,
  expectedVisitId: id,
  type: v.literal("complete"),
  stepId: id,
  input: v.unknown(),
};
const returnFields = {
  ...businessMetadata,
  expectedVisitId: id,
  type: v.literal("return"),
  target: id,
  reason: v.optional(v.string()),
};
const commandSchema = v.variant("type", [
  v.object(completeFields),
  v.object(returnFields),
]);
const successSchema = v.object({
  ...metadata,
  expectedVisitId: id,
  type: v.literal("effect_succeeded"),
  effectId: id,
});

/** Schema for the first step's input and the metadata passed to {@link start}. */
export function getStartSchema<C>(definition: RuntimeDefinition<C>) {
  const step = definition.steps[firstStepId(definition)];
  if (!step) throw new Error("Workflow references an unknown first step");
  return v.object({ ...businessMetadata, input: step.input });
}

/**
 * Schema for commands available at this visit. Returns undefined while an
 * effect is pending or after completion. Authorization is checked by transition.
 */
export function getTransitionSchema<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
) {
  const view = inspect(definition, state);
  if (view.status !== "awaiting_input") return undefined;

  const { current } = view;
  const expectedVisitId = v.literal(current.visit.id);
  const complete = v.object({
    ...completeFields,
    expectedVisitId,
    stepId: v.literal(current.stepId),
    input: current.input,
  });
  const targets = view.availableActions.returnTo.map(({ stepId }) => stepId);
  return v.variant(
    "type",
    targets.length === 0
      ? [complete]
      : [
          complete,
          v.object({
            ...returnFields,
            expectedVisitId,
            target: v.picklist(targets),
          }),
        ],
  );
}

/** Reject lossy JSON values and detach accepted input from caller-owned objects. */
function jsonSnapshot(value: unknown, ancestors = new Set<object>()): Json {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    !Object.is(value, -0)
  )
    return value;
  if (typeof value !== "object" || value === null || ancestors.has(value))
    throw new Error("Non-JSON input");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return Array.from(value, (item: unknown) =>
        jsonSnapshot(item, ancestors),
      );
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new Error("Non-JSON object");
    }
    if (Reflect.ownKeys(value).length !== Object.keys(value).length)
      throw new Error("Hidden JSON properties");
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        jsonSnapshot(item, ancestors),
      ]),
    );
  } finally {
    ancestors.delete(value);
  }
}

function reject(
  state: WorkflowState,
  reason: "invalid_input",
  issues: readonly string[],
): RejectedTransition;
function reject(
  state: WorkflowState,
  reason: Exclude<RejectionReason, "invalid_input">,
): RejectedTransition;
function reject(
  state: WorkflowState,
  reason: RejectionReason,
  issues?: readonly string[],
): RejectedTransition {
  if (reason === "invalid_input") {
    if (!issues) throw new Error("Validation rejection requires issues");
    return { type: "rejected", state, reason, issues };
  }
  return { type: "rejected", state, reason };
}

function preflight<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  command: EventMetadata,
): Exclude<RejectionReason, "invalid_input"> | undefined {
  if (state.workflowName !== definition.name) return "wrong_workflow";
  // IDs are consumed only by accepted commands, across both command channels.
  if (state.history.some((event) => event.commandId === command.commandId))
    return "duplicate_command";
  if (state.status === "completed") return "workflow_completed";
  if (state.currentVisitId !== command.expectedVisitId) return "stale_visit";
  return undefined;
}

function accept<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  current: Visit,
  command: (RuntimeCommand | EffectSuccess) & Metadata,
  destination: string | null | undefined,
): TransitionResult {
  const next: Visit | undefined =
    destination == null
      ? undefined
      : {
          id: `visit:${state.visits.length + 1}`,
          stepId: destination,
          status: "awaiting_input",
        };
  const visits = state.visits.map((visit) =>
    visit.id === current.id ? current : visit,
  );
  if (next) visits.push(next);
  const currentVisitId =
    destination === undefined ? current.id : (next?.id ?? null);
  const metadata: Metadata = {
    commandId: command.commandId,
    expectedVisitId: command.expectedVisitId,
    occurredAt: command.occurredAt,
    userId: command.userId,
  };
  let event: HistoryEntry;
  if (command.type === "return") {
    if (!next) throw new Error("A return must start a new visit");
    event = {
      ...metadata,
      type: "return",
      nextVisitId: next.id,
      ...(command.reason === undefined ? {} : { reason: command.reason }),
    };
  } else {
    event = { ...metadata, type: command.type, nextVisitId: currentVisitId };
  }
  const data = {
    workflowName: definition.name,
    visits,
    history: [...state.history, event],
  };
  const nextState: WorkflowState =
    currentVisitId === null
      ? { ...data, status: "completed", currentVisitId: null }
      : { ...data, status: "running", currentVisitId };
  return {
    type: "accepted",
    state: nextState,
    effects: current.status === "awaiting_effect" ? [current.effect] : [],
  };
}

/** Check the step and its input against the definition, then validate at runtime. */
export function transition<D extends RuntimeDefinition<never>>(
  definition: D,
  state: WorkflowState,
  command: Command<NoInfer<D>>,
  options?: TransitionOptions,
): TransitionResult {
  return transitionFromRuntime(definition, state, command, options);
}

/**
 * Validates and applies a business command in the {@link RuntimeCommand} format.
 * Use `definition.complete(...)` or `definition.return(...)` to build typed
 * commands. Command metadata and step inputs are also checked at runtime.
 * Returns any planned effects for the caller to execute.
 */
export function transitionFromRuntime<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  rawCommand: RuntimeCommand,
  options?: TransitionOptions,
): TransitionResult {
  const parsed = v.safeParse(commandSchema, rawCommand);
  if (!parsed.success) return reject(state, "invalid_command");
  const command = parsed.output;
  const failure = preflight(definition, state, command);
  if (failure) return reject(state, failure);
  const current = state.visits.at(-1);
  if (!current || current.id !== state.currentVisitId)
    throw new Error("Invalid workflow state");
  if (current.status === "awaiting_effect")
    return reject(state, "effect_pending");
  if (current.status !== "awaiting_input")
    throw new Error("Current visit is not awaiting input");
  if (command.type === "complete" && command.stepId !== current.stepId)
    return reject(state, "wrong_step");
  const step = definition.steps[current.stepId];
  if (!step) throw new Error("State references an unknown step");
  if (
    step.assignee !== undefined &&
    options?.authorize?.({
      userId: command.userId,
      assignee: step.assignee,
      workflowName: definition.name,
      stepId: current.stepId,
      action: command.type,
    }) !== true
  )
    return reject(state, "forbidden");
  const index = definition.order.indexOf(current.stepId);
  if (command.type === "return") {
    const target = definition.order.indexOf(command.target);
    if (target === -1) return reject(state, "unknown_step");
    if (target >= index) return reject(state, "not_past_step");
    return accept(
      definition,
      state,
      { ...current, status: "returned" },
      command,
      command.target,
    );
  }
  const result = v.safeParse(step.input, command.input);
  if (!result.success)
    return reject(
      state,
      "invalid_input",
      result.issues.map((issue) => issue.message),
    );
  let input: Json;
  try {
    input = jsonSnapshot(result.output);
  } catch {
    return reject(state, "non_json_input");
  }
  if (step.hasEffect) {
    const effect: Effect = {
      id: `${current.id}:onComplete`,
      stepId: current.stepId,
      visitId: current.id,
      handler: "onComplete",
      input,
    };
    return accept(
      definition,
      state,
      { ...current, status: "awaiting_effect", input, effect },
      command,
      undefined,
    );
  }
  return accept(
    definition,
    state,
    { ...current, status: "completed", input },
    command,
    definition.order[index + 1] ?? null,
  );
}

/** Separate runtime channel: call only after the pending effect has succeeded. */
export function effectSucceeded<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  notification: EffectSuccess,
): TransitionResult {
  const parsed = v.safeParse(successSchema, notification);
  if (!parsed.success) return reject(state, "invalid_command");
  const command = parsed.output;
  const failure = preflight(definition, state, command);
  if (failure) return reject(state, failure);
  const current = state.visits.at(-1);
  if (current?.status !== "awaiting_effect")
    return reject(state, "no_pending_effect");
  if (current.effect.id !== command.effectId)
    return reject(state, "wrong_effect");
  const submission = state.history.at(-1);
  if (
    submission?.type !== "complete" ||
    submission.expectedVisitId !== current.id
  )
    throw new Error("Pending effect must follow its accepted submission");
  const index = definition.order.indexOf(current.stepId);
  return accept(
    definition,
    state,
    { ...current, status: "completed" },
    { ...command, userId: submission.userId },
    definition.order[index + 1] ?? null,
  );
}

/** Execute the pending effect using a trusted persisted state from this definition. */
export async function executeEffect<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  context: NoInfer<C>,
): Promise<void> {
  if (state.workflowName !== definition.name)
    throw new Error("State belongs to a different workflow");
  const index = state.visits.findIndex(
    (visit) => visit.id === state.currentVisitId,
  );
  const visit = state.visits[index];
  if (state.status !== "running" || visit?.status !== "awaiting_effect")
    throw new Error("No pending effect");
  const effect = visit.effect;
  const step = Object.hasOwn(definition.steps, effect.stepId)
    ? definition.steps[effect.stepId]
    : undefined;
  if (
    !step?.hasEffect ||
    effect.handler !== "onComplete" ||
    effect.id !== `${effect.visitId}:onComplete`
  ) {
    throw new Error("Unknown effect handler");
  }
  // Give each attempt its own copy so a handler cannot mutate persisted input.
  // Snapshot all past inputs before invoking user code. Never reparse schema outputs.
  const past = state.visits
    .slice(0, index)
    .filter((visit) => visit.status === "completed")
    .map((visit) => ({
      stepId: visit.stepId,
      visitId: visit.id,
      input: jsonSnapshot(visit.input),
    }));
  const all = (stepId: string) => {
    if (!Object.hasOwn(definition.steps, stepId))
      throw new Error("Unknown input step");
    return past
      .filter((item) => item.stepId === stepId)
      .map(({ visitId, input }) => ({ visitId, input: jsonSnapshot(input) }));
  };
  await step[stepExecution](jsonSnapshot(effect.input), context, {
    latest: (stepId) => all(stepId).at(-1)?.input,
    all,
  });
}
