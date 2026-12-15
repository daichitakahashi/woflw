import * as v from "valibot";
import { expect, test } from "vitest";
import type { TransitionResult } from "./workflow.ts";
import {
  effectSucceeded,
  getHistory,
  initialState,
  inspect,
  start,
  transition,
  workflow,
} from "./workflow.ts";

const metadata = {
  userId: "requester",
  commandId: "start",
  occurredAt: "2026-11-05T00:00:00.000Z",
};
const definition = workflow(({ step }) => ({
  name: "inspection",
  title: "確認用",
  steps: {
    entry: step(v.object({ name: v.string() }), {
      title: "申請",
      form: { name: { label: "名前" } },
    }),
    review: step(v.object({}), { title: "承認", effect: true }),
    done: step(v.object({}), { title: "最終確認" }),
  },
}));
function accepted(result: TransitionResult) {
  if (result.type !== "accepted") throw new Error(result.reason);
  return result.state;
}

test("inspect exposes the current schema, form, allowed actions and latest inputs", () => {
  const state = initialState(definition);
  const initial = inspect(definition, state);
  expect(initial.current).toMatchObject({
    stepId: "entry",
    title: "申請",
    form: { name: { label: "名前" } },
  });
  expect(initial.current?.input).toBe(definition.steps.entry.input);
  expect(initial.availableActions).toEqual({ complete: true, returnTo: [] });
  expect(initial.pendingEffects).toEqual([]);
  const next = accepted(start(definition, { name: "original" }, metadata));
  const view = inspect(definition, next);
  expect(view.current?.title).toBe("承認");
  expect(view.availableActions.returnTo).toEqual([
    { stepId: "entry", title: "申請" },
  ]);
  expect(view.latestInputs).toEqual([
    {
      stepId: "entry",
      title: "申請",
      visitId: "visit:1",
      input: { name: "original" },
    },
  ]);
});

test("inspect blocks business actions while effects are pending and after completion", () => {
  const next = accepted(start(definition, { name: "original" }, metadata));
  const pending = accepted(
    transition(
      definition,
      next,
      definition.complete(
        "review",
        {},
        { ...metadata, commandId: "review", expectedVisitId: "visit:2" },
      ),
    ),
  );
  const view = inspect(definition, pending);
  expect(view.availableActions).toEqual({ complete: false, returnTo: [] });
  expect(view.pendingEffects).toEqual([pending.visits[1]?.effect]);
  const advanced = accepted(
    effectSucceeded(definition, pending, {
      ...metadata,
      type: "effect_succeeded",
      commandId: "success",
      expectedVisitId: "visit:2",
      effectId: "visit:2:onComplete",
    }),
  );
  expect(
    inspect(definition, advanced).availableActions.returnTo.map(
      (step) => step.stepId,
    ),
  ).toEqual(["entry", "review"]);
  const done = accepted(
    transition(
      definition,
      advanced,
      definition.complete(
        "done",
        {},
        { ...metadata, commandId: "done", expectedVisitId: "visit:3" },
      ),
    ),
  );
  expect(inspect(definition, done)).toMatchObject({
    current: null,
    availableActions: { complete: false, returnTo: [] },
    pendingEffects: [],
  });
});

test("history joins original inputs, timestamps and return endpoints after resubmission and JSON restoration", () => {
  const first = accepted(start(definition, { name: "original" }, metadata));
  const returned = accepted(
    transition(
      definition,
      first,
      definition.return(
        "entry",
        { ...metadata, commandId: "return", expectedVisitId: "visit:2" },
        "名前を修正",
      ),
    ),
  );
  const reapplied = accepted(
    transition(
      definition,
      returned,
      definition.complete(
        "entry",
        { name: "revised" },
        { ...metadata, commandId: "reapply", expectedVisitId: "visit:3" },
      ),
    ),
  );
  const restored = JSON.parse(JSON.stringify(reapplied));
  const snapshot = JSON.stringify(restored);
  const events = getHistory(definition, restored);
  expect(events[0]).toMatchObject({
    input: { name: "original" },
    occurredAt: metadata.occurredAt,
    from: { stepId: "entry", visitId: "visit:1", title: "申請" },
  });
  expect(events[1]).toMatchObject({
    type: "return",
    reason: "名前を修正",
    from: { stepId: "review", visitId: "visit:2" },
    to: { stepId: "entry", visitId: "visit:3" },
  });
  expect(events[2]?.input).toEqual({ name: "revised" });
  expect(inspect(definition, restored).latestInputs[0]?.input).toEqual({
    name: "revised",
  });
  expect(JSON.stringify(restored)).toBe(snapshot);
});

test("inspection and history reject mismatched workflow definitions", () => {
  const state = { ...initialState(definition), workflowName: "different" };
  expect(() => inspect(definition, state)).toThrow("different workflow");
  expect(() => getHistory(definition, state)).toThrow("different workflow");
});

test("history distinguishes input acceptance, return and effect success without inventing optional data", () => {
  const definition = workflow(({ step }) => ({
    name: "single-effect",
    steps: { only: step(v.object({ count: v.number() }), { effect: true }) },
  }));
  const pending = accepted(start(definition, { count: 0 }, metadata));
  const view = inspect(definition, pending);
  expect(view.status).toBe("awaiting_effect");
  if (view.status !== "awaiting_effect")
    throw new Error("Expected pending effect");
  expect(view.current.visit.input).toEqual({ count: 0 });
  expect(view.pendingEffects[0].id).toBe(view.current.visit.effect.id);
  const submitted = getHistory(definition, pending)[0];
  expect(submitted).toMatchObject({
    type: "complete",
    input: { count: 0 },
    to: { visitId: "visit:1" },
  });
  const done = accepted(
    effectSucceeded(definition, pending, {
      ...metadata,
      type: "effect_succeeded",
      commandId: "success",
      expectedVisitId: "visit:1",
      effectId: view.pendingEffects[0].id,
    }),
  );
  const completion = getHistory(definition, done).at(-1);
  expect(completion).toMatchObject({
    type: "effect_succeeded",
    to: null,
    userId: metadata.userId,
  });
  expect(completion).not.toHaveProperty("input");
  expect(inspect(definition, done).status).toBe("completed");
});

test("inspection rejects a running state pointing to a closed visit instead of exposing impossible actions", () => {
  const state: import("./workflow.ts").WorkflowState = {
    ...initialState(definition),
    visits: [
      {
        id: "visit:1",
        stepId: "entry",
        status: "completed",
        input: { name: "done" },
      },
    ],
  };
  expect(() => inspect(definition, state)).toThrow("active visit");
});

test("complete history must refer to accepted input before exposing it as required data", () => {
  const state: import("./workflow.ts").WorkflowState = {
    ...initialState(definition),
    history: [
      {
        ...metadata,
        expectedVisitId: "visit:1",
        type: "complete",
        nextVisitId: "visit:1",
      },
    ],
  };
  expect(() => getHistory(definition, state)).toThrow(
    "requires accepted input",
  );
});
