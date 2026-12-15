import type * as v from "valibot";
import { stepExecution } from "./execution.ts";
import type {
  CompleteCommand,
  Json,
  Metadata,
  ReturnCommand,
  RuntimeCommand,
} from "./workflow.ts";

export type Schema = v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;
export type Field = {
  readonly label: string;
  readonly type?: "text" | "number" | "textarea";
  readonly placeholder?: string;
  readonly description?: string;
  readonly example?: string | number;
  readonly required?: boolean;
};
type InputSchemas = Record<string, { readonly input: Schema }>;
export type PastInput<T> = { readonly visitId: string; readonly input: T };
/** Completed visits before the executing visit, including earlier return cycles. */
export type InputHistory<S extends InputSchemas> = {
  readonly latest: <K extends Extract<keyof S, string>>(
    stepId: K,
  ) => v.InferOutput<S[K]["input"]> | undefined;
  readonly all: <K extends Extract<keyof S, string>>(
    stepId: K,
  ) => readonly PastInput<v.InferOutput<S[K]["input"]>>[];
};
export type RuntimeInputHistory = {
  readonly latest: (stepId: string) => Json | undefined;
  readonly all: (stepId: string) => readonly PastInput<Json>[];
};
export type Handler<S extends Schema, C, H = RuntimeInputHistory> = (args: {
  input: v.InferOutput<S>;
  context: C;
  inputs: H;
}) => void | Promise<void>;
type StepOptions<S extends Schema> = {
  readonly assignee?: string;
  readonly title?: string;
  readonly description?: string;
  readonly actionLabel?: string;
  readonly form?: Partial<{
    readonly [K in Extract<keyof v.InferInput<S>, string>]: Field;
  }>;
};
export type Step<S extends Schema, C, E extends boolean = boolean> = {
  readonly input: S;
  readonly assignee?: string;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly form: Readonly<Record<string, Field>>;
  readonly hasEffect: E;
  readonly [stepExecution]: (
    input: Json,
    context: C,
    inputs: RuntimeInputHistory,
  ) => Promise<void>;
};
type Steps<C> = Record<string, Step<Schema, C>>;
export type StepId<D extends { steps: object }> = Extract<
  keyof D["steps"],
  string
>;
type SchemaSteps = Record<string, { input: Schema; hasEffect: boolean }>;
type CompleteArguments<S extends SchemaSteps> = {
  [K in Extract<keyof S, string>]: [
    stepId: K,
    input: v.InferInput<S[K]["input"]>,
    metadata: Metadata,
  ];
}[Extract<keyof S, string>];
type Handlers<S extends SchemaSteps, C> = {
  readonly [K in keyof S as S[K]["hasEffect"] extends false
    ? never
    : K]: Handler<S[K]["input"], C, InputHistory<S>>;
};
type BoundSteps<S extends SchemaSteps, C> = {
  readonly [K in keyof S]: Step<S[K]["input"], C, S[K]["hasEffect"]>;
};
export type Definition<C, S extends Steps<C> = Steps<C>> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly steps: S;
  readonly order: readonly Extract<keyof S, string>[];
  readonly complete: <A extends CompleteArguments<S>>(
    ...args: A
  ) => CompleteCommand<{ steps: S }, A[0]>;
  readonly return: <K extends Extract<keyof S, string>>(
    target: K,
    metadata: Metadata,
    reason?: string,
  ) => ReturnCommand<K>;
  readonly withHandlers: <Context>(
    handlers: Handlers<S, Context>,
  ) => Definition<Context, BoundSteps<S, Context>>;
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
    handlers: Handlers<S, Context>,
  ): Definition<Context, BoundSteps<S, Context>> {
    // A single erasure boundary for dynamically looking up schema-specific handlers.
    const lookup = { ...handlers } as Record<
      string,
      (args: {
        input: Json;
        context: Context;
        inputs: RuntimeInputHistory;
      }) => void | Promise<void>
    >;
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
          ...(step.assignee === undefined ? {} : { assignee: step.assignee }),
          title: step.title,
          description: step.description,
          actionLabel: step.actionLabel,
          form: step.form,
          hasEffect: step.hasEffect,
          async [stepExecution](input, context, inputs) {
            const handler = Object.hasOwn(lookup, key)
              ? lookup[key]
              : undefined;
            if (handler) await handler({ input, context, inputs });
          },
        };
        return [key, Object.freeze(next)];
      }),
    ) as BoundSteps<S, Context>;
    return makeDefinition<Context, BoundSteps<S, Context>>(
      name,
      title,
      description,
      bound,
    );
  }
  function complete<A extends CompleteArguments<S>>(
    ...args: A
  ): CompleteCommand<{ steps: S }, A[0]>;
  function complete(
    ...[stepId, input, metadata]: CompleteArguments<S>
  ): RuntimeCommand {
    return { ...metadata, type: "complete", stepId, input };
  }
  const definition: Definition<C, S> = {
    name,
    title,
    description,
    steps: declaredSteps,
    order: Object.freeze(order),
    withHandlers,
    complete,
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
    options?: StepOptions<NoInfer<S>>,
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
    handlerOptions?: StepOptions<S>,
  ): Step<S, undefined> {
    const handler = typeof options === "function" ? options : undefined;
    const config = typeof options === "function" ? handlerOptions : options;
    const hasEffect =
      handler !== undefined ||
      (typeof options === "object" && options.effect === true);
    return Object.freeze({
      input,
      hasEffect,
      ...(config?.assignee === undefined ? {} : { assignee: config.assignee }),
      title: config?.title ?? "",
      description: config?.description ?? "",
      actionLabel: config?.actionLabel ?? "提出する",
      form: Object.freeze({ ...config?.form }),
      async [stepExecution](
        value: Json,
        context: undefined,
        inputs: RuntimeInputHistory,
      ) {
        if (hasEffect && !handler)
          throw new Error("Effect handler is not bound");
        // Values are persisted schema OUTPUT; parsing again would repeat transformations.
        if (handler)
          await handler({ input: value as v.InferOutput<S>, context, inputs });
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
