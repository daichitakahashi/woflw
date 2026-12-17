import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import * as v from "valibot";
import type { RejectedTransition } from "../../src/workflow.ts";
import { startFromRuntime, transitionFromRuntime } from "../../src/workflow.ts";
import {
  demoAuthorization,
  demoUserId,
  getDefinition,
} from "../server/definition.ts";
import { commandSchema, startSchema } from "../shared/requests.ts";
import type { InstanceDetail } from "../shared/types.ts";
import type { Store } from "./store.ts";

const bodyCommandSchema = v.looseObject({
  instanceId: v.pipe(v.string(), v.uuid()),
  type: v.optional(v.picklist(["complete", "return"]), "complete"),
  stepId: v.optional(v.string()),
});

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const missing = () => json({ error: "見つかりません" }, 404);

function rejected(result: RejectedTransition, defaultStatus: number) {
  return json(
    {
      error: "操作を受理できませんでした",
      reason: result.reason,
      issues: result.issues,
    },
    result.reason === "forbidden" ? 403 : defaultStatus,
  );
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 64 * 1024) {
      request.resume();
      throw new RangeError("リクエストボディが大きすぎます");
    }
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function startInstance(store: Store, body: unknown) {
  const parsed = v.safeParse(startSchema, body);
  if (!parsed.success) return json({ error: "開始リクエストが不正です" }, 400);
  const { workflowName, input, failFirstEffect } = parsed.output;
  const definition = getDefinition(workflowName);
  if (!definition) return json({ error: "ワークフローが見つかりません" }, 400);
  const occurredAt = new Date().toISOString();
  const result = startFromRuntime(
    definition,
    input,
    { commandId: randomUUID(), userId: demoUserId, occurredAt },
    demoAuthorization,
  );
  if (result.type === "rejected") return rejected(result, 400);
  const id = randomUUID();
  store.create(id, result.state, failFirstEffect, occurredAt);
  return json({ id, state: result.state }, 201);
}

function submitCommand(
  store: Store,
  item: NonNullable<ReturnType<Store["read"]>>,
  body: unknown,
) {
  const parsed = v.safeParse(commandSchema, body);
  if (!parsed.success) return json({ error: "操作リクエストが不正です" }, 400);
  const definition = getDefinition(item.state.workflowName);
  if (!definition) return missing();
  const command = {
    ...parsed.output,
    userId: demoUserId,
    occurredAt: new Date().toISOString(),
  };
  const result = transitionFromRuntime(
    definition,
    item.state,
    command,
    demoAuthorization,
  );
  if (result.type === "rejected") return rejected(result, 409);
  if (!store.commit(item, result.state)) {
    return json({ reason: "stale_visit", error: "状態が更新されました" }, 409);
  }
  return json({ commandId: command.commandId, state: result.state }, 202);
}

export async function handleApi(
  store: Store,
  request: IncomingMessage,
  url: URL,
) {
  const path = url.pathname;
  const method = request.method;
  if (path === "/api/instances") {
    if (method === "GET") return json(store.list());
    if (method === "POST") return startInstance(store, await readJson(request));
  }
  if (path === "/api/commands" && method === "POST") {
    const envelope = v.safeParse(bodyCommandSchema, await readJson(request));
    if (!envelope.success)
      return json({ error: "操作リクエストが不正です" }, 400);
    const { instanceId, ...command } = envelope.output;
    const item = store.read(instanceId);
    if (!item) return missing();
    const stepId = command.stepId ?? item.state.visits.at(-1)?.stepId;
    return submitCommand(store, item, { ...command, stepId });
  }

  const match = /^\/api\/instances\/([^/]+)(?:\/(receipts))?$/.exec(path);
  if (!match?.[1]) return missing();
  const item = store.read(match[1]);
  if (!item) return missing();
  if (method === "GET" && !match[2]) {
    const { attempts: _, revision: __, ...detail } = item;
    return json(detail satisfies InstanceDetail);
  }
  if (method === "GET" && match[2] === "receipts") {
    const id = url.searchParams.get("commandId");
    const accepted = item.state.history.some(
      (event) => event.type !== "effect_succeeded" && event.commandId === id,
    );
    return json({ type: accepted ? "accepted" : "pending" });
  }
  return missing();
}
