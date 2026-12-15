import type { Field, RuntimeDefinition, Schema } from "./definition.ts";
import type {
  AwaitingEffectVisit,
  AwaitingInputVisit,
  Effect,
  HistoryEntry,
  Json,
  WorkflowState,
} from "./workflow.ts";

export type StepReference = { readonly stepId: string; readonly title: string };
export type VisitReference = StepReference & { readonly visitId: string };
type Current<V extends AwaitingInputVisit | AwaitingEffectVisit> =
  StepReference & {
    readonly visit: V;
    readonly input: Schema;
    readonly assignee?: string;
    readonly description: string;
    readonly actionLabel: string;
    readonly form: Readonly<Record<string, Field>>;
  };
type InspectionData = {
  readonly latestInputs: readonly (VisitReference & { readonly input: Json })[];
};
export type Inspection = InspectionData &
  (
    | {
        readonly status: "awaiting_input";
        readonly current: Current<AwaitingInputVisit>;
        readonly availableActions: {
          readonly complete: true;
          readonly returnTo: readonly StepReference[];
        };
        readonly pendingEffects: readonly [];
      }
    | {
        readonly status: "awaiting_effect";
        readonly current: Current<AwaitingEffectVisit>;
        readonly availableActions: {
          readonly complete: false;
          readonly returnTo: readonly [];
        };
        readonly pendingEffects: readonly [Effect];
      }
    | {
        readonly status: "completed";
        readonly current: null;
        readonly availableActions: {
          readonly complete: false;
          readonly returnTo: readonly [];
        };
        readonly pendingEffects: readonly [];
      }
  );
export type HistoryEvent =
  | (Extract<HistoryEntry, { type: "complete" }> & {
      readonly from: VisitReference;
      readonly to: VisitReference | null;
      readonly input: Json;
    })
  | (Extract<HistoryEntry, { type: "return" }> & {
      readonly from: VisitReference;
      readonly to: VisitReference;
      readonly input?: never;
    })
  | (Extract<HistoryEntry, { type: "effect_succeeded" }> & {
      readonly from: VisitReference;
      readonly to: VisitReference | null;
      readonly input?: never;
    });

function unexpected(value: never): never {
  throw new Error("Unexpected workflow variant", { cause: value });
}

function assertDefinition<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
) {
  if (definition.name !== state.workflowName)
    throw new Error("State belongs to a different workflow");
}
function stepRef<C>(
  definition: RuntimeDefinition<C>,
  stepId: string,
): StepReference {
  const step = Object.hasOwn(definition.steps, stepId)
    ? definition.steps[stepId]
    : undefined;
  if (!step) throw new Error("Unknown step in workflow state");
  return { stepId, title: step.title || stepId };
}

/** Derived state is discriminated by lifecycle; no schemas are persisted. */
export function inspect<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
): Inspection {
  assertDefinition(definition, state);
  const latest = new Map<string, VisitReference & { readonly input: Json }>();
  for (const item of state.visits)
    if (item.input !== undefined)
      latest.set(item.stepId, {
        ...stepRef(definition, item.stepId),
        visitId: item.id,
        input: item.input,
      });
  const latestInputs = definition.order.flatMap((id) => {
    const item = latest.get(id);
    return item ? [item] : [];
  });
  if (state.status === "completed")
    return {
      status: "completed",
      current: null,
      availableActions: { complete: false, returnTo: [] },
      pendingEffects: [],
      latestInputs,
    };
  const visit = state.visits.find((item) => item.id === state.currentVisitId);
  if (!visit) throw new Error("Missing current visit");
  function current<V extends AwaitingInputVisit | AwaitingEffectVisit>(
    visit: V,
  ): Current<V> {
    const ref = stepRef(definition, visit.stepId);
    const step = definition.steps[visit.stepId];
    if (!step) throw new Error("Unknown step in workflow state");
    return {
      ...ref,
      visit,
      input: step.input,
      ...(step.assignee === undefined ? {} : { assignee: step.assignee }),
      description: step.description,
      actionLabel: step.actionLabel,
      form: step.form,
    };
  }
  switch (visit.status) {
    case "awaiting_input": {
      const index = definition.order.indexOf(visit.stepId);
      if (index < 0) throw new Error("Unknown step in workflow order");
      return {
        status: "awaiting_input",
        current: current(visit),
        availableActions: {
          complete: true,
          returnTo: definition.order
            .slice(0, index)
            .map((id) => stepRef(definition, id)),
        },
        pendingEffects: [],
        latestInputs,
      };
    }
    case "awaiting_effect":
      return {
        status: "awaiting_effect",
        current: current(visit),
        availableActions: { complete: false, returnTo: [] },
        pendingEffects: [visit.effect],
        latestInputs,
      };
    case "completed":
    case "returned":
      throw new Error("Running state must reference an active visit");
  }
}

/** Event kind determines required input and whether a destination can be null. */
export function getHistory<C>(
  definition: RuntimeDefinition<C>,
  state: WorkflowState,
): readonly HistoryEvent[] {
  assertDefinition(definition, state);
  const visits = new Map(state.visits.map((visit) => [visit.id, visit]));
  const ref = (id: string): VisitReference => {
    const visit = visits.get(id);
    if (!visit) throw new Error("History references a missing visit");
    return { ...stepRef(definition, visit.stepId), visitId: visit.id };
  };
  return state.history.map((entry): HistoryEvent => {
    const from = ref(entry.expectedVisitId);
    switch (entry.type) {
      case "complete": {
        const visit = visits.get(entry.expectedVisitId);
        if (visit?.input === undefined)
          throw new Error("Complete history requires accepted input");
        return {
          ...entry,
          from,
          to: entry.nextVisitId === null ? null : ref(entry.nextVisitId),
          input: visit.input,
        };
      }
      case "return":
        return { ...entry, from, to: ref(entry.nextVisitId) };
      case "effect_succeeded":
        return {
          ...entry,
          from,
          to: entry.nextVisitId === null ? null : ref(entry.nextVisitId),
        };
      default:
        return unexpected(entry);
    }
  });
}
