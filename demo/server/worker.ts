import * as v from "valibot";
import { start, transition } from "../../src/workflow.ts";
import type { StartPayload } from "../shared/types.ts";
import { demoAuthorization, demoUserId, getDefinition } from "./definition.ts";
import { listInstances, readEffects, readInstance } from "./store.ts";

export { SealRequestWorkflow } from "./workflow.ts";

const startSchema = v.object({
  workflowName: v.string(),
  input: v.unknown(),
  failFirstEffect: v.optional(v.boolean(), false),
});
const commandSchema = v.variant("type", [
  v.object({
    type: v.literal("complete"),
    commandId: v.pipe(v.string(), v.uuid()),
    expectedVisitId: v.string(),
    stepId: v.string(),
    input: v.unknown(),
  }),
  v.object({
    type: v.literal("return"),
    commandId: v.pipe(v.string(), v.uuid()),
    expectedVisitId: v.string(),
    target: v.string(),
    reason: v.optional(v.string()),
  }),
]);
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (url.pathname === "/api/instances" && request.method === "GET")
        return json(await listInstances(env.DB));
      if (url.pathname === "/api/instances" && request.method === "POST") {
        const parsed = v.safeParse(startSchema, await request.json());
        if (!parsed.success)
          return json({ error: "開始リクエストが不正です" }, 400);
        const occurredAt = new Date().toISOString();
        const definition = getDefinition(parsed.output.workflowName);
        if (!definition)
          return json({ error: "ワークフローが見つかりません" }, 400);
        const result = start(
          definition,
          parsed.output.input,
          { commandId: crypto.randomUUID(), occurredAt, userId: demoUserId },
          demoAuthorization,
        );
        if (result.type === "rejected" && result.reason === "forbidden")
          return json({ error: "この操作を行う権限がありません" }, 403);
        if (result.type === "rejected")
          return json(
            {
              error: "入力内容を確認してください",
              issues: result.issues,
              reason: result.reason,
            },
            400,
          );
        const id = crypto.randomUUID();
        const payload: StartPayload = {
          initialState: result.state,
          failFirstEffect: parsed.output.failFirstEffect,
        };
        await env.DB.prepare(
          "INSERT INTO instances (id, state, initial_state, revision, created_at, fail_first_effect) VALUES (?, ?, ?, ?, ?, ?)",
        )
          .bind(
            id,
            JSON.stringify(result.state),
            JSON.stringify(result.state),
            result.state.history.length,
            occurredAt,
            parsed.output.failFirstEffect ? 1 : 0,
          )
          .run();
        try {
          await env.WORKFLOW.create({ id, params: payload });
        } catch (error) {
          await env.DB.prepare("DELETE FROM instances WHERE id = ?")
            .bind(id)
            .run();
          throw error;
        }
        return json({ id, state: result.state }, 201);
      }
      const match =
        /^\/api\/instances\/([a-zA-Z0-9-]+)(?:\/(commands|receipts)\/?)?$/.exec(
          url.pathname,
        );
      if (!match?.[1]) return json({ error: "見つかりません" }, 404);
      const id = match[1];
      const instance = await readInstance(env.DB, id);
      if (!instance) return json({ error: "申請が見つかりません" }, 404);
      if (request.method === "GET" && !match[2]) {
        const runtime = await (await env.WORKFLOW.get(id)).status();
        return json({
          ...instance,
          runtimeStatus: runtime.status,
          effects: await readEffects(env.DB, id),
        });
      }
      if (request.method === "GET" && match[2] === "receipts") {
        const row = await env.DB.prepare(
          "SELECT result FROM command_results WHERE instance_id = ? AND command_id = ?",
        )
          .bind(id, url.searchParams.get("commandId") ?? "")
          .first<{ result: string }>();
        return json(row ? JSON.parse(row.result) : { type: "pending" });
      }
      if (request.method === "POST" && match[2] === "commands") {
        const parsed = v.safeParse(commandSchema, await request.json());
        if (!parsed.success)
          return json({ error: "操作リクエストが不正です" }, 400);
        const command = {
          ...parsed.output,
          userId: demoUserId,
          occurredAt: new Date().toISOString(),
        };
        const definition = getDefinition(instance.state.workflowName);
        if (!definition)
          return json({ error: "ワークフローが見つかりません" }, 400);
        const result = transition(
          definition,
          instance.state,
          command,
          demoAuthorization,
        );
        if (result.type === "rejected")
          return json(
            {
              error: "この操作を受理できませんでした",
              reason: result.reason,
              issues: result.issues,
            },
            result.reason === "forbidden" ? 403 : 409,
          );
        await (await env.WORKFLOW.get(id)).sendEvent({
          type: "command",
          payload: { command: JSON.stringify(command) },
        });
        return json({ commandId: command.commandId }, 202);
      }
      return json({ error: "この操作は利用できません" }, 405);
    } catch (error) {
      console.error(error);
      if (error instanceof SyntaxError)
        return json({ error: "JSON が不正です" }, 400);
      return json(
        {
          error: "処理に失敗しました。ローカルサーバーのログを確認してください",
        },
        500,
      );
    }
  },
} satisfies ExportedHandler<Env>;
