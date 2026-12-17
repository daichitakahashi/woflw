import * as v from "valibot";
import { expect, test } from "vitest";
import type { WorkflowState } from "./workflow.ts";
import {
  effectSucceeded,
  executeEffect,
  initialState,
  transition,
  transitionFromRuntime,
  workflow,
} from "./workflow.ts";

const declaration = workflow(({ step }) => ({
  name: "seal-history",
  steps: {
    request: step(
      v.object({
        documentKey: v.pipe(
          v.string(),
          v.transform((value) => `${value}!`),
        ),
        destination: v.string(),
      }),
    ),
    approval: step(v.object({}), { effect: true }),
    completion: step(v.object({ scannedDocumentKey: v.string() })),
  },
}));
const metadata = (state: WorkflowState) => ({
  userId: "requester",
  commandId: `command:${state.history.length}`,
  expectedVisitId: state.currentVisitId ?? "",
  occurredAt: "2026-11-06T00:00:00.000Z",
});
function submit(state: WorkflowState, input: unknown) {
  const visit = state.visits.at(-1);
  if (!visit) throw new Error("Missing visit");
  const result = transitionFromRuntime(declaration, state, {
    ...metadata(state),
    type: "complete",
    stepId: visit.stepId,
    input,
  });
  if (result.type !== "accepted") throw new Error(result.reason);
  return result.state;
}
function acknowledge(state: WorkflowState) {
  const effect = state.visits.at(-1)?.effect;
  if (!effect) throw new Error("Missing effect");
  const result = effectSucceeded(declaration, state, {
    ...metadata(state),
    type: "effect_succeeded",
    effectId: effect.id,
  });
  if (result.type !== "accepted") throw new Error(result.reason);
  return result.state;
}
function pending() {
  return submit(
    submit(initialState(declaration), {
      documentKey: "original",
      destination: "A",
    }),
    {},
  );
}

test("handlers read transformed past inputs, excluding current and unvisited steps", async () => {
  const definition = declaration.withHandlers<undefined>({
    approval: ({ inputs, input }) => {
      expect(inputs.latest("request")).toEqual({
        documentKey: "original!",
        destination: "A",
      });
      expect(inputs.all("request")).toEqual([
        {
          visitId: "visit:1",
          input: { documentKey: "original!", destination: "A" },
        },
      ]);
      expect(input).toEqual({});
      expect(inputs.latest("approval")).toBeUndefined();
      expect(inputs.all("approval")).toEqual([]);
      expect(inputs.latest("completion")).toBeUndefined();
      expect(inputs.all("completion")).toEqual([]);
    },
  });
  await executeEffect(definition, pending(), undefined);
});

test("return cycles and JSON restoration retain all completed visits, including earlier visits to the current step", async () => {
  const first = acknowledge(pending());
  const returned = transition(
    declaration,
    first,
    declaration.return("request", metadata(first), "宛先修正"),
  );
  if (returned.type !== "accepted") throw new Error(returned.reason);
  const second = submit(
    submit(returned.state, { documentKey: "revised", destination: "B" }),
    {},
  );
  const restored: WorkflowState = JSON.parse(JSON.stringify(second));
  const before = JSON.stringify(restored);
  let attempts = 0;
  const definition = declaration.withHandlers<undefined>({
    approval: ({ inputs }) => {
      attempts++;
      expect(inputs.latest("request")).toEqual({
        documentKey: "revised!",
        destination: "B",
      });
      expect(
        inputs
          .all("request")
          .map((item) => [item.visitId, item.input.destination]),
      ).toEqual([
        ["visit:1", "A"],
        ["visit:4", "B"],
      ]);
      expect(inputs.all("approval")).toEqual([
        { visitId: "visit:2", input: {} },
      ]);
      const previous = inputs.latest("request");
      if (previous) previous.destination = "mutated";
      expect(inputs.latest("request")?.destination).toBe("B");
      if (attempts === 1) throw new Error("temporary failure");
    },
  });
  await expect(executeEffect(definition, restored, undefined)).rejects.toThrow(
    "temporary failure",
  );
  await executeEffect(definition, restored, undefined);
  expect(attempts).toBe(2);
  expect(JSON.stringify(restored)).toBe(before);
});

test("a first-step effect has no previous inputs, and rejects unknown runtime step names", async () => {
  const definition = workflow(({ step }) => ({
    name: "first-effect",
    steps: { request: step(v.string(), { effect: true }) },
  })).withHandlers<undefined>({
    request: ({ inputs }) => {
      expect(inputs.latest("request")).toBeUndefined();
      expect(inputs.all("request")).toEqual([]);
      // Exercise untyped JavaScript callers without weakening the public API.
      expect(() => Reflect.apply(inputs.latest, null, ["missing"])).toThrow(
        "Unknown input step",
      );
    },
  });
  const result = transition(
    definition,
    initialState(definition),
    definition.complete("request", "first", metadata(initialState(definition))),
  );
  if (result.type !== "accepted") throw new Error(result.reason);
  await executeEffect(definition, result.state, undefined);
});

test("execution requires a pending state belonging to the definition", async () => {
  const definition = declaration.withHandlers<undefined>({
    approval: () => {},
  });
  await expect(
    executeEffect(definition, initialState(definition), undefined),
  ).rejects.toThrow("No pending effect");
  await expect(
    executeEffect(
      definition,
      { ...pending(), workflowName: "other" },
      undefined,
    ),
  ).rejects.toThrow("different workflow");
});
