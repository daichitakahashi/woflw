import { type ComponentType, createElement } from "react";
import type { BaseIssue } from "valibot";
import { type FormStep, getInputFields, type InputField } from "./form.ts";

export type { FormStep, InputField } from "./form.ts";
export { getInputFields } from "./form.ts";

export type InputComponentProps = {
  readonly field: InputField;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  /** Removes an object key or clears the entire input. */
  readonly onClear: () => void;
  readonly issues: readonly BaseIssue<unknown>[];
  readonly disabled: boolean;
};

type InputComponent = ComponentType<InputComponentProps>;

export type InputRegistry = {
  readonly components: Readonly<Record<string, InputComponent>>;
  readonly fallback: InputComponent;
};

export type WorkflowInputOptions = {
  readonly registry: InputRegistry;
  readonly value: unknown;
  readonly onChange: (value: unknown) => void;
  readonly issues?: readonly BaseIssue<unknown>[];
  readonly disabled?: boolean;
};

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  if (value !== null && typeof value === "object" && !Array.isArray(value))
    return value as Readonly<Record<string, unknown>>;
  return {};
}

function lookup(registry: InputRegistry, type: string | undefined) {
  return type !== undefined && Object.hasOwn(registry.components, type)
    ? registry.components[type]
    : undefined;
}

/** Returns field definitions and render functions. Call Component() in the list layout. */
export function workflowInputs(
  step: FormStep,
  {
    registry,
    value,
    onChange,
    issues = [],
    disabled = false,
  }: WorkflowInputOptions,
) {
  const record = objectValue(value);
  return getInputFields(step).map((field) => {
    const { key, metadata, schema, type } = field;
    const override = metadata?.type;
    const Input =
      lookup(registry, override) ??
      lookup(registry, schema.type) ??
      lookup(registry, type) ??
      registry.fallback;
    const props: InputComponentProps = {
      field,
      value:
        key === null
          ? value
          : Object.hasOwn(record, key)
            ? record[key]
            : undefined,
      onChange:
        key === null
          ? onChange
          : (nextValue) => onChange({ ...record, [key]: nextValue }),
      onClear: () => {
        if (key === null) {
          onChange(undefined);
        } else {
          const next = { ...record };
          delete next[key];
          onChange(next);
        }
      },
      issues:
        key === null
          ? issues
          : issues.filter((issue) => issue.path?.[0]?.key === key),
      disabled,
    };
    const renderKey = key === null ? "input" : `field:${key}`;
    // workflowInputs creates a new closure on each render to capture current props.
    // Calling it gives React the registered Input type and preserves focus and local
    // state. Mounting the closure as JSX would remount the input on every update.
    const renderInput = () =>
      createElement(Input, { ...props, key: renderKey });
    return {
      key: renderKey,
      field,
      Component: renderInput,
    };
  });
}
