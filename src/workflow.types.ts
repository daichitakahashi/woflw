import * as v from "valibot";
import { sealRequest } from "../examples/seal-request.ts";
import type { StepId } from "./workflow.ts";
import { executeEffect, workflow } from "./workflow.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Expect<T extends true> = T;
export type SealSteps = Expect<
  Equal<StepId<typeof sealRequest>, "request" | "approval" | "completion">
>;
const metadata = {
  commandId: "c",
  expectedVisitId: "visit:1",
  occurredAt: "2026-11-03T08:00:00.000Z",
};
sealRequest.complete("approval", {}, metadata);
sealRequest.complete("completion", { scannedDocumentKey: "scan" }, metadata);
// @ts-expect-error unknown step
sealRequest.complete("missing", {}, metadata);
// @ts-expect-error missing required field
sealRequest.complete("completion", {}, metadata);
// @ts-expect-error wrong step/input pair
sealRequest.complete("request", { scannedDocumentKey: "scan" }, metadata);
// @ts-expect-error wrong value type
sealRequest.complete("completion", { scannedDocumentKey: 1 }, metadata);

const transformed = workflow<{ save: (value: number) => void }>()(
  ({ step }) => ({
    name: "typed",
    steps: {
      transformed: step(
        v.pipe(
          v.string(),
          v.transform((value) => value.length),
        ),
        ({ input, context }) => {
          type Output = Expect<Equal<typeof input, number>>;
          const output: Output = true;
          context.save(input);
          // @ts-expect-error schema output is a number
          input.toUpperCase();
          // @ts-expect-error context is checked
          context.missing();
          void output;
        },
      ),
    },
  }),
);
transformed.complete("transformed", "raw string", metadata);
// @ts-expect-error command accepts schema INPUT, not transformed output
transformed.complete("transformed", 42, metadata);
workflow()(({ step }) => ({
  name: "async",
  steps: {
    // @ts-expect-error async schemas are excluded from the synchronous engine
    a: step(v.objectAsync({ value: v.string() })),
  },
}));
void executeEffect(
  sealRequest,
  {
    id: "e",
    visitId: "v",
    stepId: "completion",
    handler: "onComplete",
    input: {},
  },
  // @ts-expect-error execution context must supply saveDocument
  {},
);

const variableStep: "request" | "completion" = Math.random()
  ? "request"
  : "completion";
// @ts-expect-error a union step ID cannot prove correspondence with this input
sealRequest.complete(variableStep, { scannedDocumentKey: "scan" }, metadata);

workflow()(({ step }) => ({
  name: "inference",
  steps: {
    completion: step(
      v.object({ scannedDocumentKey: v.string() }),
      ({ input, context }) => {
        type Input = Expect<
          Equal<typeof input, { scannedDocumentKey: string }>
        >;
        type Context = Expect<Equal<typeof context, undefined>>;
        const checked: [Input, Context] = [true, true];
        void checked;
      },
    ),
  },
}));

const withoutTimestamp = {
  commandId: "missing-time",
  expectedVisitId: "visit:1",
};
// @ts-expect-error timestamps are required on typed commands
sealRequest.complete("approval", {}, withoutTimestamp);
// @ts-expect-error timestamps are serialized strings, not Date objects
sealRequest.complete("approval", {}, { ...metadata, occurredAt: new Date() });
