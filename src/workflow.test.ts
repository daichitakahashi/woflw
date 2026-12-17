import * as v from "valibot";
import { assert, expect, test } from "vitest";
import { sealRequest } from "../examples/seal-request.ts";
import type {
  Effect,
  EffectSuccess,
  RuntimeCommand,
  TransitionOptions,
  TransitionResult,
  WorkflowState,
} from "./workflow.ts";
import {
  effectSucceeded,
  executeEffect,
  getHistory,
  getStartSchema,
  getTransitionSchema,
  initialState,
  inspect,
  start,
  transition,
  transitionFromRuntime,
  workflow,
} from "./workflow.ts";

const definition = sealRequest;
const occurredAt = "2026-11-03T08:00:00.000Z";
const request = { documentKey: "original.pdf", destination: "取引先" };
function current(state: WorkflowState) {
  const visit = state.visits.at(-1);
  assert.ok(visit);
  return visit;
}
function meta(
  state: WorkflowState,
  commandId = `cmd:${state.history.length + 1}`,
) {
  assert.ok(state.currentVisitId);
  return {
    userId: "requester",
    commandId,
    expectedVisitId: state.currentVisitId,
    occurredAt,
  };
}
function accepted(result: TransitionResult) {
  assert.strictEqual(result.type, "accepted");
  if (result.type !== "accepted") throw new Error(result.reason);
  return result;
}
function rejected(
  result: TransitionResult,
  reason: string,
  state: WorkflowState,
) {
  assert.strictEqual(result.type, "rejected");
  if (result.type !== "rejected") throw new Error("Unexpected acceptance");
  assert.strictEqual(result.reason, reason);
  assert.strictEqual(result.state, state);
}

test("the start schema validates metadata and applies the first step's input schema", () => {
  const flow = workflow(({ step }) => ({
    name: "start-schema",
    steps: {
      first: step(v.pipe(v.string(), v.transform(Number))),
      second: step(v.number()),
    },
  }));
  const schema = getStartSchema(flow);
  const metadata = { userId: "requester", commandId: "start", occurredAt };
  expect(v.parse(schema, { ...metadata, input: "15" })).toEqual({
    ...metadata,
    input: 15,
  });
  expect(v.safeParse(schema, { ...metadata, input: 15 }).success).toBe(false);
  expect(
    v.safeParse(schema, { ...metadata, userId: "", input: "15" }).success,
  ).toBe(false);
  const started = accepted(start(flow, "15", metadata));
  expect(started.state.visits[0]?.input).toBe(15);
});

test("the transition schema validates input and commands for the current visit", () => {
  const state = initialState(definition);
  const firstSchema = getTransitionSchema(definition, state);
  assert.ok(firstSchema);
  const submit = definition.complete("request", request, meta(state));
  expect(v.safeParse(firstSchema, submit).success).toBe(true);
  expect(v.safeParse(firstSchema, { ...submit, input: {} }).success).toBe(
    false,
  );
  expect(
    v.safeParse(firstSchema, definition.return("request", meta(state))).success,
  ).toBe(false);

  const approval = accepted(transition(definition, state, submit)).state;
  const approvalSchema = getTransitionSchema(definition, approval);
  assert.ok(approvalSchema);
  const back = definition.return("request", meta(approval));
  expect(v.safeParse(approvalSchema, back).success).toBe(true);
  expect(
    v.safeParse(approvalSchema, { ...back, target: "completion" }).success,
  ).toBe(false);
  expect(
    v.safeParse(approvalSchema, { ...submit, ...meta(approval) }).success,
  ).toBe(false);
  const returned = accepted(transition(definition, approval, back)).state;
  const returnedSchema = getTransitionSchema(definition, returned);
  assert.ok(returnedSchema);
  expect(v.safeParse(returnedSchema, submit).success).toBe(false);
  expect(
    v.safeParse(returnedSchema, { ...submit, ...meta(returned) }).success,
  ).toBe(true);

  const waiting = pending();
  expect(getTransitionSchema(definition, waiting.state)).toBeUndefined();
  const done = accepted(
    effectSucceeded(
      definition,
      waiting.state,
      notify(waiting.state, effectOf(waiting)),
    ),
  );
  expect(getTransitionSchema(definition, done.state)).toBeUndefined();
});

function complete(state: WorkflowState, input: unknown) {
  return accepted(
    transitionFromRuntime(definition, state, {
      ...meta(state),
      type: "complete",
      stepId: current(state).stepId,
      input,
    }),
  );
}
function approval() {
  return complete(initialState(definition), request).state;
}
function completion() {
  return complete(approval(), {}).state;
}
function pending() {
  return complete(completion(), { scannedDocumentKey: "scanned.pdf" });
}
function effectOf(result: ReturnType<typeof pending>): Effect {
  const effect = result.effects[0];
  assert.ok(effect);
  return effect;
}
function notify(
  state: WorkflowState,
  effect: Effect,
  commandId?: string,
): EffectSuccess {
  return {
    ...meta(state, commandId),
    type: "effect_succeeded",
    effectId: effect.id,
  };
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

test("initial state waits for the first step without executing anything", () => {
  const state = initialState(definition);
  assert.deepEqual(definition.order, ["request", "approval", "completion"]);
  assert.deepEqual(state, {
    workflowName: "seal-request",
    status: "running",
    currentVisitId: "visit:1",
    visits: [{ id: "visit:1", stepId: "request", status: "awaiting_input" }],
    history: [],
  });
});

test("valid complete advances, keeps validated input and history", () => {
  const result = complete(initialState(definition), request);
  assert.strictEqual(current(result.state).stepId, "approval");
  assert.strictEqual(result.state.visits[0]?.status, "completed");
  assert.deepEqual(result.state.visits[0]?.input, request);
  assert.strictEqual(result.state.history[0]?.type, "complete");
  assert.deepEqual(result.effects, []);
});

test("assignees use the caller's policy for starting, completing and returning", () => {
  const secured = workflow(({ step }) => ({
    name: "secured",
    steps: {
      request: step(v.object({}), { assignee: "submitters" }),
      review: step(v.object({}), { assignee: "reviewers", effect: true }),
    },
  })).withHandlers<undefined>({ review: () => {} });
  const applicant = "applicant@example.com";
  const reviewer = "reviewer@example.com";
  const members = new Map([
    ["submitters", applicant],
    ["reviewers", reviewer],
  ]);
  const options: TransitionOptions = {
    authorize: ({ assignee, userId }) => members.get(assignee) === userId,
  };
  const metadata = { commandId: "start", occurredAt, userId: applicant };
  expect(start(secured, {}, metadata)).toMatchObject({ reason: "forbidden" });
  expect(
    start(secured, {}, { ...metadata, userId: reviewer }, options),
  ).toMatchObject({ reason: "forbidden" });
  const initial = accepted(start(secured, {}, metadata, options)).state;
  expect(inspect(secured, initial).current?.assignee).toBe("reviewers");

  const reviewMeta = { ...meta(initial), userId: applicant };
  const approve = secured.complete("review", {}, reviewMeta);
  const sendBack = secured.return("request", reviewMeta);
  rejected(
    transition(secured, initial, approve, options),
    "forbidden",
    initial,
  );
  rejected(
    transition(secured, initial, sendBack, options),
    "forbidden",
    initial,
  );
  const returned = accepted(
    transition(secured, initial, { ...sendBack, userId: reviewer }, options),
  ).state;
  expect(
    getHistory(secured, JSON.parse(JSON.stringify(returned))),
  ).toMatchObject([
    { type: "complete", userId: applicant },
    { type: "return", userId: reviewer },
  ]);

  const pending = accepted(
    transition(secured, initial, { ...approve, userId: reviewer }, options),
  ).state;
  expect(getHistory(secured, pending).at(-1)).toMatchObject({
    type: "complete",
    userId: reviewer,
  });
  const done = accepted(
    effectSucceeded(secured, JSON.parse(JSON.stringify(pending)), {
      type: "effect_succeeded",
      effectId: "visit:2:onComplete",
      commandId: "review-effect",
      expectedVisitId: "visit:2",
      occurredAt,
      // @ts-expect-error Exercise runtime handling of malformed notifications.
      userId: applicant,
    }),
  ).state;
  expect(getHistory(secured, done).at(-1)).toMatchObject({
    type: "effect_succeeded",
    userId: reviewer,
  });
});

test("business commands require a string user ID", () => {
  const state = initialState(definition);
  const { userId: _, ...metadata } = meta(state);
  const withoutUserId = {
    ...metadata,
    type: "complete" as const,
    stepId: "request",
    input: request,
  };
  for (const command of [withoutUserId, { ...withoutUserId, userId: 123 }]) {
    // @ts-expect-error Exercise runtime rejection for invalid user IDs.
    rejected(transition(definition, state, command), "invalid_command", state);
  }
});

test("invalid input is rejected without mutation and its command ID remains usable", () => {
  const state = deepFreeze(initialState(definition));
  const command = {
    ...meta(state),
    type: "complete",
    stepId: "request",
    input: {},
  } satisfies RuntimeCommand;
  const result = transitionFromRuntime(definition, state, command);
  rejected(result, "invalid_input", state);
  if (result.type === "rejected") assert.ok(result.issues?.length);
  accepted(
    transitionFromRuntime(definition, state, { ...command, input: request }),
  );
});

test("a final step without a handler completes immediately", () => {
  const simple = workflow(({ step }) => ({
    name: "single",
    steps: { only: step(v.string()) },
  }));
  const state = initialState(simple);
  const result = accepted(
    transition(simple, state, simple.complete("only", "ok", meta(state))),
  );
  assert.strictEqual(result.state.status, "completed");
  assert.strictEqual(result.state.currentVisitId, null);
  assert.strictEqual(current(result.state).status, "completed");
  rejected(
    transition(simple, result.state, {
      ...meta(state, "new"),
      type: "complete",
      stepId: "only",
      input: "ok",
    }),
    "workflow_completed",
    result.state,
  );
});

test("return to any earlier step retains history, and resubmission/reapproval creates distinct visits", () => {
  const state = completion();
  const returned = accepted(
    transition(definition, state, {
      ...meta(state),
      type: "return",
      target: "request",
      reason: "宛先修正",
    }),
  ).state;
  assert.strictEqual(current(returned).stepId, "request");
  assert.strictEqual(current(returned).id, "visit:4");
  assert.strictEqual(returned.visits[2]?.status, "returned");
  assert.deepEqual(returned.visits[0]?.input, request);
  assert.strictEqual(returned.history[2]?.reason, "宛先修正");
  const reapplied = complete(returned, {
    ...request,
    destination: "修正先",
  }).state;
  const reapproved = complete(reapplied, {}).state;
  assert.deepEqual(
    reapproved.visits.map((visit) => visit.stepId),
    ["request", "approval", "completion", "request", "approval", "completion"],
  );
  assert.strictEqual(
    new Set(reapproved.visits.map((visit) => visit.id)).size,
    6,
  );
  assert.strictEqual(reapproved.history.length, 5);
  assert.strictEqual(reapproved.visits[0]?.status, "completed");
  // Return to the immediately preceding step is also allowed.
  const again = accepted(
    transition(definition, reapproved, {
      ...meta(reapproved),
      type: "return",
      target: "approval",
    }),
  ).state;
  assert.strictEqual(current(again).stepId, "approval");
  assert.strictEqual(current(complete(again, {}).state).stepId, "completion");
});

test("return rejects missing, current and future targets, including inherited property names", () => {
  const state = approval();
  for (const target of ["missing", "toString", "__proto__"]) {
    rejected(
      transitionFromRuntime(definition, state, {
        ...meta(state),
        type: "return",
        target,
      }),
      "unknown_step",
      state,
    );
  }
  for (const target of ["approval", "completion"]) {
    rejected(
      transitionFromRuntime(definition, state, {
        ...meta(state),
        type: "return",
        target,
      }),
      "not_past_step",
      state,
    );
  }
});

test("old visits and mismatched step IDs are rejected", () => {
  const state = approval();
  rejected(
    transition(definition, state, {
      ...meta(state),
      expectedVisitId: "visit:1",
      type: "complete",
      stepId: "request",
      input: request,
    }),
    "stale_visit",
    state,
  );
  rejected(
    transitionFromRuntime(definition, state, {
      ...meta(state),
      type: "complete",
      stepId: "completion",
      input: {},
    }),
    "wrong_step",
    state,
  );
});

test("accepted command IDs cannot be reused, even with changed payload or after JSON restoration", () => {
  const before = initialState(definition);
  const command = definition.complete("request", request, meta(before));
  const after = accepted(transition(definition, before, command)).state;
  rejected(transition(definition, after, command), "duplicate_command", after);
  rejected(
    transitionFromRuntime(definition, after, {
      ...command,
      ...meta(after, command.commandId),
      input: {},
    }),
    "duplicate_command",
    after,
  );
  const restored: WorkflowState = JSON.parse(JSON.stringify(after));
  rejected(
    transition(definition, restored, command),
    "duplicate_command",
    restored,
  );
});

test("effect plan holds the accepted input and blocks complete/return until success", () => {
  const result = pending();
  const effect = effectOf(result);
  assert.deepEqual(effect, {
    id: "visit:3:onComplete",
    stepId: "completion",
    visitId: "visit:3",
    handler: "onComplete",
    input: { scannedDocumentKey: "scanned.pdf" },
  });
  assert.strictEqual(current(result.state).status, "awaiting_effect");
  assert.strictEqual(result.state.status, "running");
  assert.deepEqual(current(result.state).effect, effect);
  rejected(
    transitionFromRuntime(definition, result.state, {
      ...meta(result.state),
      type: "complete",
      stepId: "completion",
      input: {},
    }),
    "effect_pending",
    result.state,
  );
  rejected(
    transition(definition, result.state, {
      ...meta(result.state),
      type: "return",
      target: "request",
    }),
    "effect_pending",
    result.state,
  );
  const replay = definition.complete(
    "completion",
    { scannedDocumentKey: "scanned.pdf" },
    meta(completion()),
  );
  rejected(
    transition(definition, result.state, replay),
    "duplicate_command",
    result.state,
  );
});

test("effect success completes final step; duplicate or stale notifications cannot advance twice", () => {
  const result = pending();
  const command = notify(result.state, effectOf(result));
  const done = accepted(effectSucceeded(definition, result.state, command));
  assert.strictEqual(done.state.status, "completed");
  assert.strictEqual(done.state.currentVisitId, null);
  assert.strictEqual(current(done.state).status, "completed");
  assert.deepEqual(done.effects, []);
  rejected(
    effectSucceeded(definition, done.state, command),
    "duplicate_command",
    done.state,
  );
  rejected(
    effectSucceeded(definition, done.state, {
      ...command,
      commandId: "different",
    }),
    "workflow_completed",
    done.state,
  );
});

test("effect success in a middle step advances once and an old success cannot acknowledge a new visit", () => {
  const middle = workflow(({ step }) => ({
    name: "middle",
    steps: { a: step(v.object({}), () => {}), b: step(v.object({})) },
  }));
  const start = initialState(middle);
  const pending = accepted(
    transition(middle, start, middle.complete("a", {}, meta(start))),
  );
  const effect = pending.effects[0];
  assert.ok(effect);
  const command = notify(pending.state, effect);
  const next = accepted(effectSucceeded(middle, pending.state, command)).state;
  assert.strictEqual(current(next).stepId, "b");
  rejected(effectSucceeded(middle, next, command), "duplicate_command", next);
  const returned = accepted(
    transition(middle, next, { ...meta(next), type: "return", target: "a" }),
  ).state;
  const retry = accepted(
    transition(middle, returned, middle.complete("a", {}, meta(returned))),
  );
  assert.notStrictEqual(retry.effects[0]?.id, effect.id);
  rejected(
    effectSucceeded(middle, retry.state, { ...command, commandId: "late" }),
    "stale_visit",
    retry.state,
  );
});

test("effect execution failures preserve the pending input and allow retry of the same effect", async () => {
  const result = pending();
  const state = deepFreeze(result.state);
  const snapshot = JSON.stringify(state);
  const effect = effectOf(result);
  let calls = 0;
  const context = {
    async saveDocument(key: string) {
      assert.strictEqual(key, "scanned.pdf");
      calls++;
      if (calls === 1) throw new Error("temporary");
    },
  };
  await expect(executeEffect(definition, state, context)).rejects.toThrow(
    /temporary/,
  );
  assert.strictEqual(JSON.stringify(state), snapshot);
  await executeEffect(definition, state, context);
  assert.strictEqual(calls, 2);
  assert.strictEqual(
    accepted(effectSucceeded(definition, state, notify(state, effect))).state
      .status,
    "completed",
  );
});

test("pending state round trips through JSON and can execute and acknowledge its effect", async () => {
  const original = pending();
  const restored: WorkflowState = JSON.parse(JSON.stringify(original.state));
  assert.deepEqual(restored, original.state);
  const effect = current(restored).effect;
  assert.ok(effect);
  const saved: string[] = [];
  await executeEffect(definition, restored, {
    async saveDocument(key) {
      saved.push(key);
    },
  });
  assert.deepEqual(saved, ["scanned.pdf"]);
  const done = accepted(
    effectSucceeded(definition, restored, notify(restored, effect)),
  ).state;
  assert.deepEqual(JSON.parse(JSON.stringify(done)), done);
});

test("schema output transformations are stored and passed to handlers exactly once", async () => {
  const transformed = workflow(({ step }) => ({
    name: "transform",
    steps: {
      a: step(
        v.pipe(
          v.string(),
          v.transform((input) => input.length),
        ),
        { effect: true },
      ),
    },
  })).withHandlers<{ saved: number[] }>({
    a: ({ input, context }) => {
      context.saved.push(input);
    },
  });
  const state = initialState(transformed);
  const result = accepted(
    transition(
      transformed,
      state,
      transformed.complete("a", "hello", meta(state)),
    ),
  );
  assert.strictEqual(current(result.state).input, 5);
  const effect = result.effects[0];
  assert.ok(effect);
  const context = { saved: [] as number[] };
  await executeEffect(transformed, result.state, context);
  assert.deepEqual(context.saved, [5]);
});

test("non-JSON output is rejected, including circular, sparse and non-finite values", () => {
  const loose = workflow(({ step }) => ({
    name: "json",
    steps: { a: step(v.unknown()) },
  }));
  const state = initialState(loose);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  for (const input of [
    undefined,
    new Date(),
    1n,
    NaN,
    Infinity,
    -0,
    () => {},
    new Map(),
    circular,
    [undefined],
    Array(2),
    { x: undefined },
    { [Symbol("x")]: true },
  ]) {
    rejected(
      transition(loose, state, loose.complete("a", input, meta(state))),
      "non_json_input",
      state,
    );
  }
});

test("engine is deterministic, does not execute handlers, and does not mutate state or caller input", () => {
  let executions = 0;
  const simple = workflow(({ step }) => ({
    name: "pure",
    steps: {
      a: step(v.object({ values: v.array(v.string()) }), () => {
        executions++;
      }),
    },
  }));
  const state = deepFreeze(initialState(simple));
  const input = { values: ["a"] };
  const command = simple.complete("a", input, meta(state));
  const first = accepted(transition(simple, state, command));
  assert.deepEqual(transition(simple, state, command), first);
  input.values.push("b");
  assert.deepEqual(current(first.state).input, { values: ["a"] });
  assert.strictEqual(executions, 0);
});

test("runtime boundaries reject malformed commands and keep business/runtime channels separate", () => {
  const state = initialState(definition);
  for (const command of [
    null,
    {},
    { ...meta(state), type: "complete", stepId: 1 },
    { ...meta(state), commandId: "", type: "return", target: "request" },
    { ...meta(state), type: "return", target: "request", reason: 1 },
    { ...meta(state), type: "effect_succeeded", effectId: "e" },
  ]) {
    rejected(
      // @ts-expect-error Exercise runtime rejection for malformed commands.
      transitionFromRuntime(definition, state, command),
      "invalid_command",
      state,
    );
  }
  rejected(
    effectSucceeded(
      definition,
      state,
      // @ts-expect-error Exercise runtime handling of malformed notifications.
      definition.complete("request", request, meta(state)),
    ),
    "invalid_command",
    state,
  );
  rejected(
    effectSucceeded(
      definition,
      state,
      notify(state, {
        id: "e",
        visitId: "visit:1",
        stepId: "request",
        handler: "onComplete",
        input: {},
      }),
    ),
    "no_pending_effect",
    state,
  );
  const result = pending();
  rejected(
    effectSucceeded(definition, result.state, {
      ...notify(result.state, effectOf(result)),
      effectId: "wrong",
    }),
    "wrong_effect",
    result.state,
  );
});

test("workflow mismatch is rejected; empty definitions are rejected", () => {
  const state = { ...initialState(definition), workflowName: "other" };
  rejected(
    transition(
      definition,
      state,
      definition.complete("request", request, meta(state)),
    ),
    "wrong_workflow",
    state,
  );
  assert.throws(
    () => workflow(() => ({ name: "empty", steps: {} })),
    /at least one/,
  );
});

test("handler mutations cannot change persisted input or the next retry's input", async () => {
  const definition = workflow(({ step }) => ({
    name: "handler-copy",
    steps: {
      a: step(v.object({ keys: v.array(v.string()) }), ({ input }) => {
        assert.deepEqual(input.keys, ["original"]);
        input.keys.push("mutated");
      }),
    },
  }));
  const state = initialState(definition);
  const result = accepted(
    transition(
      definition,
      state,
      definition.complete("a", { keys: ["original"] }, meta(state)),
    ),
  );
  const effect = result.effects[0];
  assert.ok(effect);
  deepFreeze(result.state);
  await executeEffect(definition, result.state, undefined);
  await executeEffect(definition, result.state, undefined);
  assert.deepEqual(current(result.state).input, { keys: ["original"] });
});

test("success, duplicate complete and return are pure against frozen pending/active states", () => {
  const pendingResult = pending();
  deepFreeze(pendingResult.state);
  const command = notify(pendingResult.state, effectOf(pendingResult));
  const first = effectSucceeded(definition, pendingResult.state, command);
  assert.deepEqual(
    effectSucceeded(definition, pendingResult.state, command),
    first,
  );
  assert.strictEqual(current(pendingResult.state).status, "awaiting_effect");
  const state = deepFreeze(completion());
  const back = definition.return("request", meta(state));
  assert.deepEqual(
    transition(definition, state, back),
    transition(definition, state, back),
  );
  assert.strictEqual(current(state).status, "awaiting_input");
});

test("accepted commands preserve separate input acceptance and effect completion timestamps", () => {
  const result = pending();
  const successAt = "2026-11-03T08:05:00.123Z";
  const notification = {
    ...notify(result.state, effectOf(result)),
    occurredAt: successAt,
  };
  const done = accepted(
    effectSucceeded(definition, deepFreeze(result.state), notification),
  );
  expect(
    done.state.history
      .slice(-2)
      .map(({ type, occurredAt }) => ({ type, occurredAt })),
  ).toStrictEqual([
    { type: "complete", occurredAt },
    { type: "effect_succeeded", occurredAt: successAt },
  ]);
  expect(result.state.history.at(-1)?.occurredAt).toBe(occurredAt);
  expect(effectSucceeded(definition, result.state, notification)).toStrictEqual(
    done,
  );
  rejected(
    effectSucceeded(definition, done.state, {
      ...notification,
      occurredAt: "2026-11-03T08:10:00.000Z",
    }),
    "duplicate_command",
    done.state,
  );
  expect(JSON.parse(JSON.stringify(done.state))).toStrictEqual(done.state);
});

test("return timestamps, source, destination, reason and old input can be displayed after resubmission and JSON restoration", () => {
  const before = deepFreeze(completion());
  const returnAt = "2026-11-03T09:00:00.000Z";
  const returnCommand = definition.return(
    "request",
    { ...meta(before), occurredAt: returnAt },
    "宛先修正",
  );
  const returned = accepted(transition(definition, before, returnCommand));
  const resubmission = definition.complete(
    "request",
    { ...request, destination: "修正先" },
    { ...meta(returned.state), occurredAt: "2026-11-03T09:30:00.000Z" },
  );
  const reapplied = accepted(
    transition(definition, returned.state, resubmission),
  );
  const reapproved = complete(reapplied.state, {}).state;
  const restored: WorkflowState = JSON.parse(JSON.stringify(reapproved));
  const visits = new Map(restored.visits.map((visit) => [visit.id, visit]));
  const returns = restored.history
    .filter((entry) => entry.type === "return")
    .map((entry) => ({
      occurredAt: entry.occurredAt,
      from: visits.get(entry.expectedVisitId)?.stepId,
      to:
        entry.nextVisitId === null
          ? undefined
          : visits.get(entry.nextVisitId)?.stepId,
      reason: entry.reason,
    }));
  expect(returns).toStrictEqual([
    {
      occurredAt: returnAt,
      from: "completion",
      to: "request",
      reason: "宛先修正",
    },
  ]);
  const inputs = restored.history
    .filter(
      (entry) =>
        entry.type === "complete" &&
        visits.get(entry.expectedVisitId)?.stepId === "request",
    )
    .map((entry) => ({
      occurredAt: entry.occurredAt,
      input: visits.get(entry.expectedVisitId)?.input,
    }));
  expect(inputs).toStrictEqual([
    { occurredAt, input: request },
    {
      occurredAt: "2026-11-03T09:30:00.000Z",
      input: { ...request, destination: "修正先" },
    },
  ]);
  expect(transition(definition, before, returnCommand)).toStrictEqual(returned);
  rejected(
    transition(definition, restored, {
      ...returnCommand,
      occurredAt: "2026-11-03T10:00:00.000Z",
    }),
    "duplicate_command",
    restored,
  );
  expect(before.history).toHaveLength(2);
});

test.each([
  undefined,
  null,
  123,
  "",
  "not-a-date",
  "2026-11-03",
  "2026-11-03T08:00:00",
  "2026-02-30T08:00:00.000Z",
  "2026-13-01T08:00:00.000Z",
  "2026-11-03T25:00:00.000Z",
  "2026-11-03T08:00:00Z",
  "2026-11-03T17:00:00.000+09:00",
  new Date("2026-11-03T08:00:00.000Z"),
])(
  "rejects invalid timestamps (%s) in complete, return and effect success without changing history",
  (invalidTime) => {
    const start = deepFreeze(initialState(definition));
    const completeCommand = definition.complete(
      "request",
      request,
      meta(start),
    );
    rejected(
      transition(definition, start, {
        ...completeCommand,
        // @ts-expect-error Exercise runtime rejection for non-string timestamps.
        occurredAt: invalidTime,
      }),
      "invalid_command",
      start,
    );
    accepted(transition(definition, start, completeCommand));
    const approvalState = deepFreeze(approval());
    rejected(
      transition(definition, approvalState, {
        ...meta(approvalState),
        type: "return",
        target: "request",
        // @ts-expect-error Exercise runtime rejection for non-string timestamps.
        occurredAt: invalidTime,
      }),
      "invalid_command",
      approvalState,
    );
    const result = pending();
    deepFreeze(result.state);
    rejected(
      effectSucceeded(definition, result.state, {
        ...notify(result.state, effectOf(result)),
        // @ts-expect-error Exercise runtime handling of malformed notifications.
        occurredAt: invalidTime,
      }),
      "invalid_command",
      result.state,
    );
  },
);

test("a missing timestamp is rejected, while valid leap dates and arbitrary event order are preserved", () => {
  const state = initialState(definition);
  rejected(
    // @ts-expect-error Exercise runtime rejection for a missing timestamp.
    transition(definition, state, {
      type: "complete",
      stepId: "request",
      input: request,
      userId: "requester",
      commandId: "missing-time",
      expectedVisitId: "visit:1",
    }),
    "invalid_command",
    state,
  );
  const first = accepted(
    transition(
      definition,
      state,
      definition.complete("request", request, {
        ...meta(state),
        occurredAt: "2024-02-29T23:59:59.999Z",
      }),
    ),
  );
  const second = accepted(
    transition(
      definition,
      first.state,
      definition.complete(
        "approval",
        {},
        { ...meta(first.state), occurredAt: "2024-02-29T00:00:00.000Z" },
      ),
    ),
  );
  expect(second.state.history.map((event) => event.occurredAt)).toStrictEqual([
    "2024-02-29T23:59:59.999Z",
    "2024-02-29T00:00:00.000Z",
  ]);
});
