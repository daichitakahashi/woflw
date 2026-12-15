import * as v from "valibot";
import { expect, test } from "vitest";
import { executeEffect, start, transition, workflow } from "./workflow.ts";

const metadata = {
  userId: "requester",
  commandId: "start",
  occurredAt: "2026-11-05T00:00:00.000Z",
};
const declaration = workflow(({ step }) => ({
  name: "expense",
  title: "経費精算",
  description: "経費を申請します",
  steps: {
    claim: step(
      v.object({
        amount: v.pipe(
          v.string(),
          v.transform((value) => Number(value)),
        ),
      }),
      {
        title: "申請",
        description: "金額を入力",
        actionLabel: "申請する",
        effect: true,
        form: { amount: { label: "金額", example: "100" } },
      },
    ),
    review: step(v.object({}), { title: "確認", actionLabel: "確認する" }),
  },
}));

test("start accepts schema input and preserves transformed output before binding handlers", () => {
  const result = start(declaration, { amount: "100" }, metadata);
  expect(result.type).toBe("accepted");
  if (result.type !== "accepted") throw new Error(result.reason);
  expect(result.state.visits[0]?.input).toEqual({ amount: 100 });
  expect(result.state.history[0]).toMatchObject({
    ...metadata,
    expectedVisitId: "visit:1",
  });
  expect(result.effects[0]?.input).toEqual({ amount: 100 });
  expect(result.state.visits[0]?.status).toBe("awaiting_effect");
  expect(start(declaration, { amount: 100 }, metadata)).toMatchObject({
    type: "rejected",
    reason: "invalid_input",
  });
});

test("server handlers receive schema OUTPUT and their own context without mutating shared declarations", async () => {
  const saved: number[] = [];
  const bound = declaration.withHandlers<{ save: (amount: number) => void }>({
    claim: ({ input, context }) => {
      context.save(input.amount);
      input.amount = 999;
    },
  });
  expect(bound.order).toEqual(declaration.order);
  expect(bound.title).toBe("経費精算");
  expect(bound.steps.claim.form).toEqual(declaration.steps.claim.form);
  const result = start(bound, { amount: "100" }, metadata);
  if (result.type !== "accepted" || !result.effects[0])
    throw new Error("No effect");
  expect(saved).toEqual([]);
  await executeEffect(bound, result.state, {
    save: (amount) => saved.push(amount),
  });
  expect(saved).toEqual([100]);
  expect(result.state.visits[0]?.input).toEqual({ amount: 100 });
  await expect(
    executeEffect(declaration, result.state, undefined),
  ).rejects.toThrow("not bound");
});

test("binding requires exactly the declared effect handlers at runtime, including prototype names", () => {
  const bind = declaration.withHandlers<undefined>;
  expect(() => Reflect.apply(bind, null, [{}])).toThrow("exactly");
  expect(() =>
    Reflect.apply(bind, null, [{ claim: () => {}, review: () => {} }]),
  ).toThrow("exactly");
  const special = workflow(({ step }) => ({
    name: "prototype",
    steps: { toString: step(v.string(), { effect: true }) },
  }));
  expect(() =>
    Reflect.apply(special.withHandlers<undefined>, null, [{}]),
  ).toThrow("exactly");
});

test("typed return command generation delegates past-step checks to the engine", () => {
  const direct = workflow(({ step }) => ({
    name: "direct",
    steps: { first: step(v.string()), last: step(v.object({})) },
  }));
  const result = start(direct, "original", metadata);
  if (result.type !== "accepted") throw new Error(result.reason);
  const command = direct.return(
    "first",
    { ...metadata, commandId: "return", expectedVisitId: "visit:2" },
    "修正依頼",
  );
  expect(command).toMatchObject({
    type: "return",
    target: "first",
    reason: "修正依頼",
  });
  expect(transition(direct, result.state, command).type).toBe("accepted");
  expect(
    transition(
      direct,
      result.state,
      direct.return("last", {
        ...metadata,
        commandId: "same",
        expectedVisitId: "visit:2",
      }),
    ),
  ).toMatchObject({ type: "rejected", reason: "not_past_step" });
});

test("bound definitions retain their registered handlers if the caller later changes the handler map", async () => {
  const calls: string[] = [];
  const handlers = {
    claim: () => {
      calls.push("original");
    },
  };
  const bound = declaration.withHandlers<undefined>(handlers);
  handlers.claim = () => {
    calls.push("replacement");
  };
  const result = start(bound, { amount: "100" }, metadata);
  if (result.type !== "accepted" || !result.effects[0])
    throw new Error("No effect");
  await executeEffect(bound, result.state, undefined);
  expect(calls).toEqual(["original"]);
});
