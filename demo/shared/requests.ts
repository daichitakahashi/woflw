import * as v from "valibot";

export const startSchema = v.object({
  workflowName: v.string(),
  input: v.unknown(),
  failFirstEffect: v.optional(v.boolean(), false),
});
const commandMetadata = {
  commandId: v.pipe(v.string(), v.uuid()),
  expectedVisitId: v.string(),
};
export const commandSchema = v.variant("type", [
  v.object({
    type: v.literal("complete"),
    ...commandMetadata,
    stepId: v.string(),
    input: v.unknown(),
  }),
  v.object({
    type: v.literal("return"),
    ...commandMetadata,
    target: v.string(),
    reason: v.optional(v.string()),
  }),
]);
