import * as v from "valibot";
import { workflow } from "../src/workflow.ts";

export type Context = {
  saveDocument: (documentKey: string, destination: string) => Promise<void>;
};

// This declaration can be imported by a browser without importing service implementations.
export const sealRequestDeclaration = workflow(({ step }) => ({
  name: "seal-request",
  title: "捺印申請",
  steps: {
    request: step(
      v.object({ documentKey: v.string(), destination: v.string() }),
      {
        title: "申請",
        actionLabel: "申請する",
        form: {
          documentKey: { label: "申請書類のキー" },
          destination: { label: "提出先" },
        },
      },
    ),
    approval: step(v.object({}), { title: "承認", actionLabel: "承認する" }),
    completion: step(v.object({ scannedDocumentKey: v.string() }), {
      title: "完了報告",
      actionLabel: "完了報告を提出",
      effect: true,
      form: { scannedDocumentKey: { label: "捺印済み書類のキー" } },
    }),
  },
}));

// Bind this part on the server. input is inferred from the schema's OUTPUT.
export const sealRequest = sealRequestDeclaration.withHandlers<Context>({
  completion: async ({ input, context, inputs }) => {
    const request = inputs.latest("request");
    if (!request) throw new Error("Missing request input");
    await context.saveDocument(input.scannedDocumentKey, request.destination);
  },
});
