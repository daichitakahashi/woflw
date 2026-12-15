import assert from "node:assert/strict";
import type { InstanceDetail } from "../demo/shared/types.ts";

const base = process.env.DEMO_URL ?? "http://127.0.0.1:5173";
const nodeDemo = process.env.DEMO_RUNTIME === "node";
async function request<T>(
  path: string,
  body?: unknown,
  status = 200,
): Promise<T> {
  const response = await fetch(
    `${base}/api${path}`,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const value: unknown = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value as T;
}
async function waitFor(
  id: string,
  ready: (instance: InstanceDetail) => boolean,
) {
  for (let i = 0; i < 150; i++) {
    const instance = await request<InstanceDetail>(`/instances/${id}`);
    if (ready(instance)) return instance;
    assert.notEqual(instance.runtimeStatus, "errored", "Workflow failed");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    "Workflow did not reach the expected state within 15 seconds",
  );
}
const scenarios = [
  {
    name: "seal-request",
    steps: ["request", "approval", "completion"],
    input: {
      documentKey: "smoke/original.pdf",
      destination: "動作確認用サンプル",
    },
    revised: {
      documentKey: "smoke/revised.pdf",
      destination: "修正後のサンプル",
    },
    finalInput: { scannedDocumentKey: "smoke/scanned.pdf" },
    invalid: { documentKey: " ", destination: "" },
  },
  {
    name: "expense-request",
    steps: ["claim", "managerReview", "payment", "confirmation"],
    input: { purpose: "交通費", amount: 3200, receiptKey: "smoke/receipt.pdf" },
    revised: {
      purpose: "交通費",
      amount: 3000,
      receiptKey: "smoke/receipt.pdf",
    },
    finalInput: { transferReference: "TRANSFER-TEST-1" },
    invalid: { purpose: "交通費", amount: -1, receiptKey: "receipt.pdf" },
  },
];
await request("/instances", { workflowName: "unknown", input: {} }, 400);
for (const scenario of scenarios) {
  await request(
    "/instances",
    { workflowName: scenario.name, input: scenario.invalid },
    400,
  );
  const created = await request<{ id: string }>(
    "/instances",
    {
      workflowName: scenario.name,
      input: scenario.input,
      failFirstEffect: true,
    },
    201,
  );
  const id = created.id;
  let instance = await waitFor(
    id,
    (item) => item.state.visits.at(-1)?.stepId === scenario.steps[1],
  );
  assert.equal(instance.state.workflowName, scenario.name);
  assert.equal(
    instance.effects.length,
    1,
    "Retried effect must be recorded once",
  );
  assert.equal(instance.initialState.visits[0]?.status, "awaiting_effect");
  assert.equal(
    instance.state.history[0]?.occurredAt,
    instance.initialState.history[0]?.occurredAt,
  );
  async function sendCommand(body: object, expectedStatus: number) {
    return request(
      nodeDemo ? "/commands" : `/instances/${id}/commands`,
      nodeDemo ? { ...body, instanceId: id } : body,
      expectedStatus,
    );
  }
  async function command(body: object) {
    const commandId = crypto.randomUUID();
    await sendCommand(
      { ...body, commandId, expectedVisitId: instance.state.currentVisitId },
      202,
    );
    for (let i = 0; i < 150; i++) {
      const receipt = await request<{ type: string }>(
        `/instances/${id}/receipts?commandId=${commandId}`,
      );
      if (receipt.type === "accepted") {
        instance = await request<InstanceDetail>(`/instances/${id}`);
        return;
      }
      assert.equal(receipt.type, "pending");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Command receipt was not persisted");
  }
  await command({
    type: "complete",
    stepId: scenario.steps[1],
    input: {},
    userId: "client-supplied@example.com",
  });
  await command({
    type: "return",
    target: scenario.steps[0],
    reason: "入力内容を修正してください",
  });
  assert.equal(instance.state.visits.at(-1)?.id, "visit:4");
  await command({
    type: "complete",
    stepId: scenario.steps[0],
    input: scenario.revised,
  });
  instance = await waitFor(
    id,
    (item) => item.state.visits.at(-1)?.stepId === scenario.steps[1],
  );
  await command({ type: "complete", stepId: scenario.steps[1], input: {} });
  await sendCommand(
    {
      type: "complete",
      stepId: scenario.steps[1],
      input: {},
      commandId: crypto.randomUUID(),
      expectedVisitId: "visit:2",
    },
    409,
  );
  await command({
    type: "complete",
    stepId: scenario.steps[2],
    input: scenario.finalInput,
  });
  for (const stepId of scenario.steps.slice(3)) {
    instance = await waitFor(
      id,
      (item) => item.state.visits.at(-1)?.stepId === stepId,
    );
    await command({ type: "complete", stepId, input: {} });
  }
  instance = await waitFor(
    id,
    (item) =>
      item.state.status === "completed" && item.runtimeStatus === "complete",
  );
  assert.equal(instance.effects.length, 3);
  const finalEffect = instance.effects.find(
    (item) => item.stepId === scenario.steps[2],
  );
  assert.deepEqual(
    finalEffect?.input,
    scenario.name === "seal-request"
      ? { ...scenario.finalInput, destination: "修正後のサンプル" }
      : { ...scenario.finalInput, amount: 3000 },
  );
  assert.equal(instance.state.visits.length, scenario.steps.length + 3);
  assert.equal(
    instance.state.history.find((item) => item.type === "return")?.reason,
    "入力内容を修正してください",
  );
  assert.ok(instance.state.history.every((item) => item.occurredAt));
  for (const event of instance.state.history) {
    assert.equal(event.userId, "demo@example.com");
  }
  assert.deepEqual(
    (await request<InstanceDetail>(`/instances/${id}`)).state,
    instance.state,
  );
  console.log(
    `✓ ${scenario.name}: 初回検証・副作用再試行・承認・差戻し・再申請・完了・${nodeDemo ? "SQLite" : "D1"} 復元: ${base}/?instance=${id}`,
  );
}
