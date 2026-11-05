import * as v from "valibot";
import { workflow } from "../../src/workflow.ts";
import { completionSchema, requestSchema } from "../shared/schema.ts";

export type DemoContext = {
  record: (stepId: string, input: unknown) => Promise<void>;
};
export const sealRequest = workflow<DemoContext>()(({ step }) => ({
  name: "seal-request",
  steps: {
    request: step(requestSchema, ({ input, context }) =>
      context.record("request", input),
    ),
    approval: step(v.object({})),
    completion: step(completionSchema, ({ input, context }) =>
      context.record("completion", input),
    ),
  },
}));
