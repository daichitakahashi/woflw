import type * as v from "valibot";
import type { Command, Metadata } from "./workflow.ts";

export type Schema = v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;
export type Field = {
  readonly label: string;
  readonly type?: "text" | "number" | "textarea";
  readonly placeholder?: string;
  readonly description?: string;
  readonly example?: string | number;
  readonly required?: boolean;
};
export type Handler<S extends Schema, C> = (args: {
  input: v.InferOutput<S>;
  context: C;
}) => void | Promise<void>;
type StepOptions<S extends Schema> = {
  readonly title?: string;
  readonly description?: string;
  readonly actionLabel?: string;
  readonly form?: Partial<{
    readonly [K in Extract<keyof v.InferInput<S>, string>]: Field;
  }>;
};
export type Step<S extends Schema, C, E extends boolean = boolean> = {
  readonly input: S;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly form: Readonly<Record<string, Field>>;
  readonly hasEffect: E;
  readonly execute: (input: unknown, context: C) => Promise<void>;
};
type Steps<C> = Record<string, Step<Schema, C>>;
export type StepId<D extends { steps: object }> = Extract<
  keyof D["steps"],
  string
>;
type Handlers<S extends Steps<unknown>, C> = {
  readonly [K in keyof S as S[K]["hasEffect"] extends false
    ? never
    : K]: Handler<S[K]["input"], C>;
};
type BoundSteps<S extends Steps<unknown>, C> = {
  readonly [K in keyof S]: Step<S[K]["input"], C, S[K]["hasEffect"]>;
};
export type Definition<C, S extends Steps<C> = Steps<C>> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly steps: S;
  readonly order: readonly Extract<keyof S, string>[];
  readonly complete: (
    ...args: {
      [K in Extract<keyof S, string>]: [
        stepId: K,
        input: v.InferInput<S[K]["input"]>,
        metadata: Metadata,
      ];
    }[Extract<keyof S, string>]
  ) => Command;
  readonly return: (
    target: Extract<keyof S, string>,
    metadata: Metadata,
    reason?: string,
  ) => Command;
  readonly withHandlers: <Context>(
    handlers: Handlers<SchemaSteps<S>, Context>,
  ) => Definition<Context, BoundSteps<SchemaSteps<S>, Context>>;
};
// Strip the execution context when computing the map of schema-specific handlers.
type SchemaSteps<
  S extends Record<string, { input: Schema; hasEffect: boolean }>,
> = {
  [K in keyof S]: Step<S[K]["input"], unknown, S[K]["hasEffect"]>;
};
export type RuntimeDefinition<C> = Pick<
  Definition<C>,
  "name" | "steps" | "order"
>;
export type WorkflowDescription = Pick<
  Definition<undefined>,
  "name" | "title" | "description" | "steps" | "order"
>;

function makeDefinition<C, S extends Steps<C>>(
  name: string,
  title: string,
  description: string,
  steps: S,
): Definition<C, S> {
  const declaredSteps = Object.freeze({ ...steps });
  // Object.keys preserves JavaScript property order, including integer keys.
  const order = Object.keys(declaredSteps) as Extract<keyof S, string>[];
  if (!name || !order.length || order.some((key) => !key))
    throw new Error(
      "A workflow needs a name and at least one non-empty step ID",
    );
  function withHandlers<Context>(
    handlers: Handlers<SchemaSteps<S>, Context>,
  ): Definition<Context, BoundSteps<SchemaSteps<S>, Context>> {
    // A single erasure boundary for dynamically looking up schema-specific handlers.
    const lookup = { ...handlers } as Record<string, Handler<Schema, Context>>;
    const expected = new Set<string>(
      order.filter((key) => declaredSteps[key]?.hasEffect),
    );
    if (
      Object.keys(lookup).some((key) => !expected.has(key)) ||
      [...expected].some(
        (key) =>
          !Object.hasOwn(lookup, key) || typeof lookup[key] !== "function",
      )
    ) {
      throw new Error(
        "Handlers must match exactly the steps declaring an effect",
      );
    }
    const bound = Object.fromEntries(
      order.map((key) => {
        const step = declaredSteps[key];
        if (!step) throw new Error("Unknown step");
        const next: Step<Schema, Context> = {
          input: step.input,
          title: step.title,
          description: step.description,
          actionLabel: step.actionLabel,
          form: step.form,
          hasEffect: step.hasEffect,
          async execute(input, context) {
            const handler = Object.hasOwn(lookup, key)
              ? lookup[key]
              : undefined;
            if (handler) await handler({ input, context });
          },
        };
        return [key, Object.freeze(next)];
      }),
    ) as BoundSteps<SchemaSteps<S>, Context>;
    return makeDefinition<Context, BoundSteps<SchemaSteps<S>, Context>>(
      name,
      title,
      description,
      bound,
    );
  }
  const definition: Definition<C, S> = {
    name,
    title,
    description,
    steps: declaredSteps,
    order: Object.freeze(order),
    withHandlers,
    complete: (...[stepId, input, metadata]) => ({
      ...metadata,
      type: "complete",
      stepId,
      input,
    }),
    return: (target, metadata, reason) => ({
      ...metadata,
      type: "return",
      target,
      ...(reason === undefined ? {} : { reason }),
    }),
  };
  return Object.freeze(definition);
}

/** Share the declaration with clients; bind effect implementations on the server. */
function createHelpers() {
  function step<S extends Schema>(input: S): Step<S, undefined, false>;
  function step<S extends Schema>(
    input: S,
    onComplete: Handler<S, undefined>,
  ): Step<S, undefined, true>;
  function step<S extends Schema>(
    input: S,
    options: StepOptions<NoInfer<S>> & { readonly effect: true },
  ): Step<S, undefined, true>;
  function step<S extends Schema>(
    input: S,
    options: StepOptions<NoInfer<S>> & { readonly effect?: false },
  ): Step<S, undefined, false>;
  function step<S extends Schema>(
    input: S,
    options?: Handler<S, undefined> | (StepOptions<S> & { effect?: boolean }),
  ): Step<S, undefined> {
    const handler = typeof options === "function" ? options : undefined;
    const config = typeof options === "object" ? options : {};
    const hasEffect = handler !== undefined || config.effect === true;
    return Object.freeze({
      input,
      hasEffect,
      title: config.title ?? "",
      description: config.description ?? "",
      actionLabel: config.actionLabel ?? "提出する",
      form: Object.freeze({ ...config.form }),
      async execute(value: unknown, context: undefined) {
        if (hasEffect && !handler)
          throw new Error("Effect handler is not bound");
        // Values are persisted schema OUTPUT; parsing again would repeat transformations.
        if (handler)
          await handler({ input: value as v.InferOutput<S>, context });
      },
    });
  }
  return { step };
}

const helpers = Object.freeze(createHelpers());

/** Context is bound separately, so declarations need only one inference pass. */
export function workflow<const S extends Steps<undefined>>(
  build: (helpers: Readonly<ReturnType<typeof createHelpers>>) => {
    name: string;
    title?: string;
    description?: string;
    steps: S;
  },
): Definition<undefined, S> {
  const config = build(helpers);
  return makeDefinition<undefined, S>(
    config.name,
    config.title ?? config.name,
    config.description ?? "",
    config.steps,
  );
}
