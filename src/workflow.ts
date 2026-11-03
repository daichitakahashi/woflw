import * as v from "valibot";

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };
type Schema = v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;
export type Step<S extends Schema, C> = {
  readonly input: S;
  readonly hasEffect: boolean;
  readonly execute: (input: unknown, context: C) => Promise<void>;
};
type Steps<C> = Record<string, Step<Schema, C>>;
export type StepId<D extends { steps: object }> = Extract<
  keyof D["steps"],
  string
>;

type Metadata = {
  readonly commandId: string;
  readonly expectedVisitId: string;
  /** Supplied by the runtime; UTC ISO 8601 with millisecond precision. */
  readonly occurredAt: string;
};
export type Command = Metadata &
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
export type EffectSuccess = Metadata & {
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
export type Visit = {
  readonly id: string;
  readonly stepId: string;
  readonly status:
    | "awaiting_input"
    | "awaiting_effect"
    | "completed"
    | "returned";
  readonly input?: Json;
  readonly effect?: Effect;
};
export type HistoryEntry = Metadata & {
  readonly type: "complete" | "return" | "effect_succeeded";
  readonly nextVisitId: string | null;
  readonly reason?: string;
};
export type WorkflowState = {
  readonly workflowName: string;
  readonly status: "running" | "completed";
  readonly currentVisitId: string | null;
  readonly visits: readonly Visit[];
  readonly history: readonly HistoryEntry[];
};
export type RejectionReason =
  | "invalid_command"
  | "wrong_workflow"
  | "duplicate_command"
  | "workflow_completed"
  | "stale_visit"
  | "wrong_step"
  | "invalid_input"
  | "non_json_input"
  | "effect_pending"
  | "unknown_step"
  | "not_past_step"
  | "no_pending_effect"
  | "wrong_effect";
export type TransitionResult =
  | {
      readonly type: "accepted";
      readonly state: WorkflowState;
      readonly effects: readonly Effect[];
    }
  | {
      readonly type: "rejected";
      readonly state: WorkflowState;
      readonly reason: RejectionReason;
      readonly issues?: readonly string[];
    };

export type Definition<C, S extends Steps<C> = Steps<C>> = {
  readonly name: string;
  readonly steps: S;
  readonly order: readonly Extract<keyof S, string>[];
  readonly complete: (
    ...args: {
      [K in Extract<keyof S, string>]: [
        stepId: K,
        input: v.InferInput<S[K]["input"]>,
        metadata: Metadata,
      ];
    }[Extract<keyof S, string>]
  ) => Command;
};

type RuntimeDefinition<C> = Pick<Definition<C>, "name" | "steps" | "order">;

/** Context is declared once; each step infers its own schema's output. */
export function workflow<C = undefined>() {
  function step<S extends Schema>(
    input: S,
    onComplete?: (args: {
      input: v.InferOutput<S>;
      context: C;
    }) => void | Promise<void>,
  ): Step<S, C> {
    return Object.freeze({
      input,
      hasEffect: onComplete !== undefined,
      async execute(value: unknown, context: C) {
        // The engine persists validated schema OUTPUT, so do not parse/transform it twice.
        if (onComplete)
          await onComplete({ input: value as v.InferOutput<S>, context });
      },
    });
  }
  return <const S extends Steps<C>>(
    build: (helpers: { step: typeof step }) => { name: string; steps: S },
  ): Definition<C, S> => {
    const config = build({ step });
    // Object.keys preserves JavaScript's property order, including integer keys.
    const order = Object.keys(config.steps) as Extract<keyof S, string>[];
    if (!config.name || order.length === 0 || order.some((id) => !id)) {
      throw new Error(
        "A workflow needs a name and at least one non-empty step ID",
      );
    }
    return Object.freeze({
      name: config.name,
      steps: Object.freeze({ ...config.steps }),
      order: Object.freeze(order),
      complete: (...[stepId, input, metadata]) => ({
        ...metadata,
        type: "complete",
        stepId,
        input,
      }),
    });
  };
}

export function initialState<C>(
  definition: RuntimeDefinition<C>,
): WorkflowState {
  const first = definition.order[0];
  if (first === undefined) throw new Error("Workflow has no steps");
  const visit: Visit = {
    id: "visit:1",
    stepId: first,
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
const metadata = { commandId: id, expectedVisitId: id, occurredAt: timestamp };
const commandSchema = v.variant("type", [
  v.object({
    ...metadata,
    type: v.literal("complete"),
    stepId: id,
    input: v.unknown(),
  }),
  v.object({
    ...metadata,
    type: v.literal("return"),
    target: id,
    reason: v.optional(v.string()),
  }),
]);
const successSchema = v.object({
  ...metadata,
  type: v.literal("effect_succeeded"),
  effectId: id,
});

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
  reason: RejectionReason,
  issues?: readonly string[],
): TransitionResult {
  return issues
    ? { type: "rejected", state, reason, issues }
    : { type: "rejected", state, reason };
}

function preflight<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  command: Metadata,
): RejectionReason | undefined {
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
  command: Command | EffectSuccess,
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
  const event: HistoryEntry = {
    commandId: command.commandId,
    expectedVisitId: command.expectedVisitId,
    occurredAt: command.occurredAt,
    type: command.type,
    nextVisitId: currentVisitId,
    ...(command.type === "return" && command.reason !== undefined
      ? { reason: command.reason }
      : {}),
  };
  return {
    type: "accepted",
    state: {
      workflowName: definition.name,
      status: currentVisitId === null ? "completed" : "running",
      currentVisitId,
      visits,
      history: [...state.history, event],
    },
    effects:
      current.status === "awaiting_effect" && current.effect
        ? [current.effect]
        : [],
  };
}

/** Public runtime boundary: accepts unknown business commands, never executes handlers. */
export function transition<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
  rawCommand: unknown,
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
  if (command.stepId !== current.stepId) return reject(state, "wrong_step");
  const step = definition.steps[current.stepId];
  if (!step) throw new Error("State references an unknown step");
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
  notification: unknown,
): TransitionResult {
  const parsed = v.safeParse(successSchema, notification);
  if (!parsed.success) return reject(state, "invalid_command");
  const command = parsed.output;
  const failure = preflight(definition, state, command);
  if (failure) return reject(state, failure);
  const current = state.visits.at(-1);
  if (current?.status !== "awaiting_effect" || !current.effect)
    return reject(state, "no_pending_effect");
  if (current.effect.id !== command.effectId)
    return reject(state, "wrong_effect");
  const index = definition.order.indexOf(current.stepId);
  return accept(
    definition,
    state,
    { ...current, status: "completed" },
    command,
    definition.order[index + 1] ?? null,
  );
}

/** I/O adapter helper. Use only a trusted effect produced by this definition. */
export async function executeEffect<C>(
  definition: RuntimeDefinition<C>,
  effect: Effect,
  context: NoInfer<C>,
): Promise<void> {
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
  await step.execute(jsonSnapshot(effect.input), context);
}
