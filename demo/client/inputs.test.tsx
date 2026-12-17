import { renderToStaticMarkup } from "react-dom/server";
import * as v from "valibot";
import { expect, test } from "vitest";
import { workflowInputs } from "woflw/react";
import { initialState, inspect, workflow } from "../../src/workflow.ts";
import { inputRegistry } from "./inputs.tsx";

test("the demo renders a workflow input declared without form metadata", () => {
  const definition = workflow(({ step }) => ({
    name: "settings",
    steps: {
      configure: step(
        v.object({
          limit: v.pipe(v.number(), v.title("上限")),
          enabled: v.boolean(),
          tags: v.optional(v.array(v.string())),
        }),
      ),
    },
  }));
  const view = inspect(definition, initialState(definition));
  if (view.status !== "awaiting_input") throw new Error("Expected input");
  const markup = renderToStaticMarkup(
    workflowInputs(view.current, {
      registry: inputRegistry,
      value: { limit: 2.5, enabled: false, tags: ["test"] },
      onChange() {},
    }).map(({ Component }) => Component()),
  );
  expect(markup).toContain("上限");
  expect(markup).toContain('type="number" step="any"');
  expect(markup).toContain('value="2.5"');
  expect(markup).toContain('<option value="false" selected="">いいえ</option>');
  expect(markup).toContain('placeholder="JSON で入力"');
  expect(markup).toContain("&quot;test&quot;");
});
