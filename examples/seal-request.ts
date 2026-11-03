import * as v from "valibot";
import { workflow } from "../src/workflow.ts";

export type Context = {
  saveDocument: (documentKey: string) => Promise<void>;
};

export const sealRequest = workflow<Context>()(({ step }) => ({
  name: "seal-request",
  steps: {
    request: step(
      v.object({ documentKey: v.string(), destination: v.string() }),
    ),
    approval: step(v.object({})),
    completion: step(
      v.object({ scannedDocumentKey: v.string() }),
      async ({ input, context }) => {
        await context.saveDocument(input.scannedDocumentKey);
      },
    ),
  },
}));
