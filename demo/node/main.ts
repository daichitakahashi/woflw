import { mkdirSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleApi } from "./api.ts";
import { runPendingEffect } from "./effects.ts";
import { openStore } from "./store.ts";

const root = new URL("../../.woflw/client/", import.meta.url);
const assets = new Map([
  ["/", fileURLToPath(new URL("index.html", root))],
  ["/index.html", fileURLToPath(new URL("index.html", root))],
]);
for (const entry of readdirSync(new URL("assets/", root), {
  withFileTypes: true,
})) {
  if (entry.isFile()) {
    const path = `assets/${entry.name}`;
    assets.set(`/${path}`, fileURLToPath(new URL(path, root)));
  }
}
const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

const dbPath = resolve(process.env.WOFLW_WEB_DB ?? ".woflw/web.sqlite");
mkdirSync(dirname(dbPath), { recursive: true });
const store = openStore(dbPath);
const server = createServer(async (request, res) => {
  let response: Response;
  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      response = await handleApi(store, request, url);
    } else {
      const path = assets.get(url.pathname);
      response =
        path && (request.method === "GET" || request.method === "HEAD")
          ? new Response(Buffer.from(await readFile(path)), {
              headers: {
                "Content-Type":
                  contentTypes[extname(path)] ?? "application/octet-stream",
              },
            })
          : new Response("Not found", { status: 404 });
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      response = Response.json({ error: "JSON が不正です" }, { status: 400 });
    } else if (error instanceof RangeError) {
      response = Response.json({ error: error.message }, { status: 413 });
    } else {
      console.error(error);
      response = Response.json(
        { error: "処理に失敗しました" },
        { status: 500 },
      );
    }
  }
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(
    request.method === "HEAD"
      ? undefined
      : Buffer.from(await response.arrayBuffer()),
  );
});

const port = Number(process.env.WOFLW_WEB_PORT ?? 4173);
server.listen(port, "127.0.0.1", () => {
  console.log(`woflw web demo: http://127.0.0.1:${port}`);
});
let job: Promise<void> | undefined;
const timer = setInterval(() => {
  job ??= runPendingEffect(store)
    .catch((error) => console.error(error))
    .finally(() => {
      job = undefined;
    });
}, 100);

function shutdown() {
  clearInterval(timer);
  server.close(async () => {
    await job;
    store.close();
  });
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
