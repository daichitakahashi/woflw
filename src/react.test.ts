import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as v from "valibot";
import { expect, test, vi } from "vitest";
import { type InputComponentProps, workflowInputs } from "woflw/react";
import { initialState, inspect, workflow } from "./workflow.ts";

function TextInput({ field, value }: InputComponentProps) {
  return createElement("input", {
    type: "text",
    "aria-label": field.label,
    defaultValue: typeof value === "string" ? value : "",
  });
}

function DateInput({ field, value }: InputComponentProps) {
  return createElement("input", {
    type: "date",
    "aria-label": field.label,
    required: field.required,
    defaultValue: value instanceof Date ? value.toISOString().slice(0, 10) : "",
  });
}

function Textarea({ field }: InputComponentProps) {
  return createElement("textarea", { "aria-label": field.label });
}

function OtherInput({ field }: InputComponentProps) {
  return createElement("div", null, field.type);
}

const registry = {
  components: { string: TextInput, date: DateInput, textarea: Textarea },
  fallback: OtherInput,
};

const definition = workflow(({ step }) => ({
  name: "form-test",
  steps: {
    request: step(
      v.pipe(
        v.strictObject({
          name: v.pipe(v.string(), v.title("氏名"), v.trim()),
          day: v.optional(v.date()),
          memo: v.string(),
          items: v.array(v.number()),
        }),
        v.transform(({ name }) => name),
      ),
      { form: { memo: { label: "備考", type: "textarea" } } },
    ),
    review: step(v.object({})),
    date: step(v.date()),
    dynamic: step(v.objectWithRest({ name: v.string() }, v.number())),
    unset: step(v.object({ value: v.undefinedable(v.string()) })),
  },
}));

test("renders input schemas from inspect with metadata overrides and a fallback", () => {
  const view = inspect(definition, initialState(definition));
  if (view.status !== "awaiting_input") throw new Error("Expected input");
  const markup = renderToStaticMarkup(
    workflowInputs(view.current, {
      registry,
      value: { name: "Alice", day: new Date("2026-12-15") },
      onChange() {},
    }).map(({ Component }) => Component()),
  );
  expect(markup).toContain('type="text" aria-label="氏名" value="Alice"');
  expect(markup).toContain('type="date" aria-label="day" value="2026-12-15"');
  expect(markup).toContain('<textarea aria-label="備考"></textarea>');
  expect(markup).toContain("<div>array</div>");
});

test("supports custom layouts with stable field keys and component types", () => {
  const step = definition.steps.request;
  const options = { registry, value: {}, onChange: vi.fn() };
  const fields = workflowInputs(step, options);
  const updated = workflowInputs(step, {
    ...options,
    value: { name: "Alice" },
  });
  expect(fields.map(({ key, Component }) => [key, Component().type])).toEqual(
    updated.map(({ key, Component }) => [key, Component().type]),
  );
  const markup = renderToStaticMarkup(
    createElement(
      "section",
      null,
      updated.map(({ key, field, Component }, i) =>
        createElement(
          Fragment,
          { key },
          i > 0 && createElement("hr", { "data-field": field.key }),
          Component(),
        ),
      ),
    ),
  );
  expect(markup).toContain(
    'value="Alice"/><hr data-field="day"/><input type="date"',
  );
  expect(markup.match(/<hr /g)).toHaveLength(3);
});

test("binds raw values and distinguishes clearing from an explicit undefined", () => {
  const onChange = vi.fn();
  const value = { name: "  Alice  ", day: new Date("2026-12-15"), items: [1] };
  const parsed = v.safeParse(definition.steps.request.input, value);
  if (parsed.success) throw new Error("Expected missing memo issue");

  const fields = workflowInputs(definition.steps.request, {
    registry,
    value,
    onChange,
    issues: parsed.issues,
    disabled: true,
  });
  const day = fields
    .find(({ field }) => field.key === "day")
    ?.Component().props;
  const memo = fields
    .find(({ field }) => field.key === "memo")
    ?.Component().props;
  expect(day).toMatchObject({ disabled: true, issues: [] });
  expect(memo?.issues).toEqual(parsed.issues);
  day?.onClear();
  expect(onChange).toHaveBeenLastCalledWith({ name: "  Alice  ", items: [1] });
  const nextDate = new Date("2026-12-26");
  day?.onChange(nextDate);
  expect(onChange).toHaveBeenLastCalledWith({ ...value, day: nextDate });
  expect(value.day).not.toBe(nextDate);

  const [unset] = workflowInputs(definition.steps.unset, {
    registry,
    value: {},
    onChange,
  });
  unset?.Component().props.onChange(undefined);
  expect(onChange.mock.lastCall?.[0]).toHaveProperty("value", undefined);
});

test("renders root inputs as a whole and renders no fields for an empty object", () => {
  const onChange = vi.fn();
  const value = new Date("2026-12-15");
  const [date] = workflowInputs(definition.steps.date, {
    registry,
    value,
    onChange,
  });
  const input = date?.Component();
  expect(input?.type).toBe(DateInput);
  expect(input?.props.value).toBe(value);
  expect(date?.key).toBe(input?.key);
  expect(date?.field.key).toBeNull();
  input?.props.onChange(value);
  expect(onChange).toHaveBeenLastCalledWith(value);

  const props = { registry, value: {}, onChange };
  expect(workflowInputs(definition.steps.review, props)).toEqual([]);
  const [dynamic] = workflowInputs(definition.steps.dynamic, props);
  expect(dynamic?.Component().type).toBe(OtherInput);
  expect(dynamic?.field.key).toBeNull();
});
