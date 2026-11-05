import assert from "node:assert/strict";
import type { InstanceDetail } from "../demo/shared/types.ts";

const base = process.env.DEMO_URL ?? "http://127.0.0.1:5173";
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
await request(
  "/instances",
  {
    workflowName: "seal-request",
    input: { documentKey: " ", destination: "" },
  },
  400,
);
const created = await request<{ id: string }>(
  "/instances",
  {
    workflowName: "seal-request",
    input: {
      documentKey: "smoke/original.pdf",
      destination: "動作確認用サンプル",
    },
    failFirstEffect: true,
  },
  201,
);
const id = created.id;
let instance = await waitFor(
  id,
  (item) => item.state.visits.at(-1)?.stepId === "approval",
);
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
async function command(body: object) {
  const commandId = crypto.randomUUID();
  const current = instance.state.currentVisitId;
  const nextRevision = instance.state.history.length + 1;
  await request(
    `/instances/${id}/commands`,
    { ...body, commandId, expectedVisitId: current },
    202,
  );
  instance = await waitFor(
    id,
    (item) => item.state.history.length >= nextRevision,
  );
  for (let attempt = 0; attempt < 150; attempt++) {
    const receipt = await request<{ type: string }>(
      `/instances/${id}/receipts?commandId=${commandId}`,
    );
    if (receipt.type === "accepted") return;
    assert.equal(receipt.type, "pending");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Command receipt was not persisted");
}
await command({ type: "complete", stepId: "approval", input: {} });
await command({
  type: "return",
  target: "request",
  reason: "提出先を修正してください",
});
assert.equal(instance.state.visits.at(-1)?.id, "visit:4");
await command({
  type: "complete",
  stepId: "request",
  input: { documentKey: "smoke/revised.pdf", destination: "修正後のサンプル" },
});
instance = await waitFor(
  id,
  (item) => item.state.visits.at(-1)?.stepId === "approval",
);
await command({ type: "complete", stepId: "approval", input: {} });
await request(
  `/instances/${id}/commands`,
  {
    type: "complete",
    stepId: "approval",
    input: {},
    commandId: crypto.randomUUID(),
    expectedVisitId: "visit:2",
  },
  409,
);
await command({
  type: "complete",
  stepId: "completion",
  input: { scannedDocumentKey: "smoke/scanned.pdf" },
});
instance = await waitFor(
  id,
  (item) =>
    item.state.status === "completed" && item.runtimeStatus === "complete",
);
assert.equal(instance.effects.length, 3);
assert.equal(instance.state.visits.length, 6);
assert.equal(
  instance.state.history.find((item) => item.type === "return")?.reason,
  "提出先を修正してください",
);
assert.ok(instance.state.history.every((item) => item.occurredAt));
const restored = await request<InstanceDetail>(`/instances/${id}`);
assert.deepEqual(restored.state, instance.state);
console.log(
  `✓ 初回検証・副作用再試行・承認・差戻し・再申請・完了・D1 復元を確認: ${base}/?instance=${id}`,
);
