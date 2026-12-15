import type {
  Json,
  RuntimeDefinition,
  TransitionOptions,
} from "../../src/workflow.ts";
import {
  expenseRequest as expense,
  sealRequest as seal,
} from "../shared/schema.ts";

export const demoUserId = "demo@example.com";
const demoMembers = new Map([
  ["seal-requesters", new Set([demoUserId])],
  ["seal-approvers", new Set([demoUserId])],
]);
export const demoAuthorization = {
  authorize: ({ userId, assignee }) =>
    demoMembers.get(assignee)?.has(userId) === true,
} satisfies TransitionOptions;

export type DemoContext = {
  record: (stepId: string, input: Json) => Promise<void>;
};
export const sealRequest = seal.withHandlers<DemoContext>({
  request: ({ input, context }) => context.record("request", input),
  completion: ({ input, context }) => context.record("completion", input),
});
export const expenseRequest = expense.withHandlers<DemoContext>({
  claim: ({ input, context }) => context.record("claim", input),
  payment: ({ input, context }) => context.record("payment", input),
});
const definitions: readonly RuntimeDefinition<DemoContext>[] = [
  sealRequest,
  expenseRequest,
];
export function getDefinition(name: string) {
  return definitions.find((definition) => definition.name === name);
}
