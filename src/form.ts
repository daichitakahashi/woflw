import * as v from "valibot";
import type { Field, Schema } from "./definition.ts";

export type FormStep = {
  readonly input: Schema;
  readonly form: Readonly<Record<string, Field>>;
};

type FixedObject =
  | v.ObjectSchema<v.ObjectEntries, undefined>
  | v.StrictObjectSchema<v.ObjectEntries, undefined>;

const wrappers = new Set([
  "exact_optional",
  "optional",
  "nullish",
  "nullable",
  "undefinedable",
  "non_optional",
  "non_nullish",
  "non_nullable",
]);

export type InputField = {
  /** Null denotes the entire step input. */
  readonly key: string | null;
  readonly type: string;
  readonly schema: Schema;
  readonly baseSchema: Schema;
  readonly label: string;
  readonly required: boolean;
  readonly metadata: Field | undefined;
};

function describeField(
  key: InputField["key"],
  schema: Schema,
  metadata?: Field,
): InputField {
  let base = schema;
  while (wrappers.has(base.type) && "wrapped" in base)
    base = (base as Schema & { readonly wrapped: Schema }).wrapped;

  return {
    key,
    type: base.type,
    schema,
    baseSchema: base,
    metadata,
    label: metadata?.label ?? v.getTitle(schema) ?? key ?? "入力",
    required:
      metadata?.required ??
      (schema.type !== "optional" &&
        schema.type !== "exact_optional" &&
        schema.type !== "nullish" &&
        (key !== null || schema.type !== "undefinedable") &&
        !("fallback" in schema && schema.fallback !== undefined)),
  };
}

/** Lists fields for a fixed object, or a single field for the whole input. */
export function getInputFields(step: FormStep): readonly InputField[] {
  const { input, form } = step;
  if (input.type === "object" || input.type === "strict_object")
    return Object.entries((input as FixedObject).entries).map(([key, schema]) =>
      describeField(
        key,
        schema,
        Object.hasOwn(form, key) ? form[key] : undefined,
      ),
    );
  return [describeField(null, input)];
}
