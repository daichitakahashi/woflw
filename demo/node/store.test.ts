import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as v from "valibot";
import { expect, test } from "vitest";
import { initialState, transition, workflow } from "../../src/workflow.ts";
import { openStore } from "./store.ts";

test("a second SQLite connection cannot commit an update based on an old revision", () => {
  const dir = mkdtempSync(join(tmpdir(), "woflw-test-"));
  const path = join(dir, "state.sqlite");
  const first = openStore(path);
  const second = openStore(path);
  try {
    const definition = workflow(({ step }) => ({
      name: "revision",
      steps: { submit: step(v.string()) },
    }));
    const now = "2026-12-15T00:00:00.000Z";
    first.create("instance", initialState(definition), false, now);
    const initial = first.read("instance");
    const old = second.read("instance");
    if (!initial || !old) throw new Error("Missing saved instance");
    const submit = (input: string) =>
      transition(
        definition,
        old.state,
        definition.complete("submit", input, {
          commandId: input,
          expectedVisitId: "visit:1",
          userId: "demo@example.com",
          occurredAt: now,
        }),
      );
    const accepted = submit("first");
    const competing = submit("second");
    expect(accepted.type).toBe("accepted");
    expect(competing.type).toBe("accepted");
    expect(first.commit(initial, accepted.state)).toBe(true);
    expect(second.commit(old, competing.state)).toBe(false);
    expect(second.read("instance")?.state.visits[0]?.input).toBe("first");
  } finally {
    second.close();
    first.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
