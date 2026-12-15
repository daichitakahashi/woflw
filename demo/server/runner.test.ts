import { expect, test } from "vitest";
import type {
  Effect,
  RuntimeCommand,
  WorkflowState,
} from "../../src/workflow.ts";
import { executeEffect, initialState, transition } from "../../src/workflow.ts";
import {
  demoAuthorization,
  demoUserId,
  expenseRequest,
  sealRequest,
} from "./definition.ts";
import type { Runtime } from "./runner.ts";
import { runWorkflow } from "./runner.ts";

const occurredAt = "2026-11-04T00:00:00.000Z";
function start() {
  const result = transition(
    sealRequest,
    initialState(sealRequest),
    {
      type: "complete",
      commandId: "start",
      expectedVisitId: "visit:1",
      userId: demoUserId,
      occurredAt,
      stepId: "request",
      input: { documentKey: "original.pdf", destination: "取引先" },
    },
    demoAuthorization,
  );
  if (result.type !== "accepted") throw new Error(result.reason);
  return { initialState: result.state, failFirstEffect: false };
}
function commands(): RuntimeCommand[] {
  return [
    {
      type: "complete",
      stepId: "approval",
      input: {},
      commandId: "approve-1",
      expectedVisitId: "visit:2",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "return",
      target: "request",
      reason: "宛先修正",
      commandId: "return",
      expectedVisitId: "visit:3",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "request",
      input: { documentKey: "original.pdf", destination: "修正先" },
      commandId: "resubmit",
      expectedVisitId: "visit:4",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "completion",
      input: {},
      commandId: "wrong-step",
      expectedVisitId: "visit:5",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "approval",
      input: {},
      commandId: "approve-2",
      expectedVisitId: "visit:5",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "completion",
      input: { scannedDocumentKey: "scanned.pdf" },
      commandId: "finish",
      expectedVisitId: "visit:6",
      userId: demoUserId,
      occurredAt,
    },
  ];
}
function harness(pending = commands()) {
  const stepResults = new Map<string, string | WorkflowState>();
  const events = new Map<string, RuntimeCommand>();
  const names: string[] = [];
  const effects: Effect[] = [];
  const published: WorkflowState[] = [];
  const receipts: { id: string; type: string }[] = [];
  let interruptAt: string | null = null;
  const runtime: Runtime = {
    ...demoAuthorization,
    doEffect: async (name, callback) => {
      names.push(name);
      if (name === interruptAt) throw new Error("interrupted");
      const cached = stepResults.get(name);
      if (cached !== undefined) {
        if (typeof cached !== "string") throw new Error("Wrong cached type");
        return cached;
      }
      const result = await callback();
      stepResults.set(name, result);
      return result;
    },
    doState: async (name, callback) => {
      names.push(name);
      if (name === interruptAt) throw new Error("interrupted");
      const cached = stepResults.get(name);
      if (cached !== undefined) {
        if (typeof cached === "string") throw new Error("Wrong cached type");
        return structuredClone(cached);
      }
      const result = await callback();
      stepResults.set(name, structuredClone(result));
      return result;
    },
    waitForCommand: async (name) => {
      names.push(`wait:${name}`);
      const cached = events.get(name);
      if (cached) return cached;
      const command = pending.shift();
      if (!command) throw new Error("No command");
      events.set(name, command);
      return command;
    },
    publish: async (state) => {
      published.push(state);
    },
    execute: async (effect) => {
      effects.push(effect);
    },
    recordCommand: async (id, result) => {
      receipts.push({ id, type: result.type });
    },
    now: () => occurredAt,
  };
  return {
    runtime,
    names,
    effects,
    published,
    receipts,
    interrupt: (name: string | null) => {
      interruptAt = name;
    },
  };
}

test("replays the same durable steps, waits, returns and inputs without rerunning cached callbacks", async () => {
  const h = harness();
  const payload = start();
  const state = await runWorkflow(sealRequest, payload, h.runtime);
  const trace = [...h.names];
  expect(state.status).toBe("completed");
  expect(state.visits.map((visit) => visit.stepId)).toEqual([
    "request",
    "approval",
    "completion",
    "request",
    "approval",
    "completion",
  ]);
  expect(h.effects.map((effect) => effect.id)).toEqual([
    "visit:1:onComplete",
    "visit:4:onComplete",
    "visit:6:onComplete",
  ]);
  expect(h.receipts.find((item) => item.id === "wrong-step")?.type).toBe(
    "rejected",
  );
  const writes = h.published.length;
  h.names.length = 0;
  const replayed = await runWorkflow(
    sealRequest,
    JSON.parse(JSON.stringify(payload)),
    {
      ...h.runtime,
      authorize: () => {
        throw new Error("Authorization ran again during replay");
      },
    },
  );
  expect(h.names).toEqual(trace);
  expect(replayed).toEqual(state);
  expect(h.effects).toHaveLength(3);
  expect(h.published).toHaveLength(writes);
  expect(h.receipts).toHaveLength(6);
});

test("resumes after an effect succeeded but before its state was persisted", async () => {
  const h = harness();
  const payload = start();
  h.interrupt("persist:2");
  await expect(runWorkflow(sealRequest, payload, h.runtime)).rejects.toThrow(
    "interrupted",
  );
  expect(h.effects).toHaveLength(1);
  expect(h.published).toHaveLength(0);
  h.interrupt(null);
  const state = await runWorkflow(sealRequest, payload, h.runtime);
  expect(state.status).toBe("completed");
  expect(
    h.effects.filter((effect) => effect.id === "visit:1:onComplete"),
  ).toHaveLength(1);
  expect(state.history.filter((entry) => entry.type === "return")).toHaveLength(
    1,
  );
});

test("effect retry preserves the same accepted input and effect ID", async () => {
  const h = harness();
  const attempts: Effect[] = [];
  h.runtime.execute = async (effect) => {
    attempts.push(effect);
    if (attempts.length === 1) throw new Error("temporary effect failure");
  };
  const payload = start();
  await expect(runWorkflow(sealRequest, payload, h.runtime)).rejects.toThrow(
    "temporary effect failure",
  );
  const state = await runWorkflow(sealRequest, payload, h.runtime);
  expect(state.status).toBe("completed");
  expect(attempts[0]).toEqual(attempts[1]);
  expect(payload.initialState.history).toHaveLength(1);
});

test("runtime supplies the effect's state for typed past inputs and preserves it on replay", async () => {
  const h = harness();
  const destinations: string[] = [];
  const definition = sealRequest.withHandlers<undefined>({
    request: () => {},
    completion: ({ inputs }) => {
      const request = inputs.latest("request");
      if (!request) throw new Error("Missing request");
      destinations.push(request.destination);
      expect(inputs.all("request").map((item) => item.visitId)).toEqual([
        "visit:1",
        "visit:4",
      ]);
    },
  });
  h.runtime.execute = async (_effect, state) =>
    executeEffect(definition, state, undefined);
  const payload = start();
  const state = await runWorkflow(definition, payload, h.runtime);
  expect(destinations).toEqual(["修正先"]);
  expect(await runWorkflow(definition, payload, h.runtime)).toEqual(state);
  expect(destinations).toEqual(["修正先"]);
});

test("runs and replays a second four-step workflow with different IDs using the same runtime", async () => {
  const begun = transition(expenseRequest, initialState(expenseRequest), {
    type: "complete",
    stepId: "claim",
    input: { purpose: "交通費", amount: 3200, receiptKey: "receipt.pdf" },
    commandId: "start",
    expectedVisitId: "visit:1",
    userId: demoUserId,
    occurredAt,
  });
  if (begun.type !== "accepted") throw new Error(begun.reason);
  const pending: RuntimeCommand[] = [
    {
      type: "complete",
      stepId: "managerReview",
      input: {},
      commandId: "review",
      expectedVisitId: "visit:2",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "return",
      target: "claim",
      reason: "金額を修正",
      commandId: "return",
      expectedVisitId: "visit:3",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "claim",
      input: { purpose: "交通費", amount: 3000, receiptKey: "receipt.pdf" },
      commandId: "revise",
      expectedVisitId: "visit:4",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "managerReview",
      input: {},
      commandId: "review-2",
      expectedVisitId: "visit:5",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "payment",
      input: { transferReference: "T-1" },
      commandId: "pay",
      expectedVisitId: "visit:6",
      userId: demoUserId,
      occurredAt,
    },
    {
      type: "complete",
      stepId: "confirmation",
      input: {},
      commandId: "confirm",
      expectedVisitId: "visit:7",
      userId: demoUserId,
      occurredAt,
    },
  ];
  const h = harness(pending);
  const payload = { initialState: begun.state, failFirstEffect: false };
  const done = await runWorkflow(expenseRequest, payload, h.runtime);
  expect(done.status).toBe("completed");
  expect(done.visits.map((visit) => visit.stepId)).toEqual([
    "claim",
    "managerReview",
    "payment",
    "claim",
    "managerReview",
    "payment",
    "confirmation",
  ]);
  expect(h.effects.map((effect) => effect.stepId)).toEqual([
    "claim",
    "claim",
    "payment",
  ]);
  expect(done.visits[0]?.input).toMatchObject({ amount: 3200 });
  expect(done.visits[3]?.input).toMatchObject({ amount: 3000 });
  const trace = [...h.names];
  h.names.length = 0;
  expect(await runWorkflow(expenseRequest, payload, h.runtime)).toEqual(done);
  expect(h.names).toEqual(trace);
  expect(h.effects).toHaveLength(3);
});
