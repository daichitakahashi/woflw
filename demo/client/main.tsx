import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as v from "valibot";
import type {
  Json,
  WorkflowDescription,
  WorkflowState,
} from "../../src/workflow.ts";
import { getHistory, initialState, inspect } from "../../src/workflow.ts";
import { getWorkflow, workflows } from "../shared/schema.ts";
import type { InstanceDetail, InstanceSummary } from "../shared/types.ts";
import "./style.css";

const fallbackWorkflow = (() => {
  const first = workflows[0];
  if (!first) throw new Error("No workflow definitions");
  return first;
})();

function date(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
function statusOf(definition: WorkflowDescription, state: WorkflowState) {
  const view = inspect(definition, state);
  switch (view.status) {
    case "completed":
      return { text: "完了", className: "success" };
    case "awaiting_effect":
      return { text: "処理中", className: "processing" };
    case "awaiting_input":
      return { text: `${view.current.title}待ち`, className: "active" };
  }
}

const reasonLabels: Record<string, string> = {
  stale_visit:
    "状態が更新されました。内容を確認して、もう一度操作してください。",
  duplicate_command: "この操作はすでに受け付けています。",
  effect_pending: "副作用を実行中です。完了するまでお待ちください。",
  invalid_input: "入力内容を確認してください。",
  forbidden: "この操作を行う権限がありません。",
  workflow_completed: "このワークフローは完了しています。",
};
const nodeDemo = import.meta.env.VITE_DEMO_RUNTIME === "node";
const runtimeName = nodeDemo ? "Node.js" : "Cloudflare Workflows";
const storageName = nodeDemo ? "SQLite" : "D1";
async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(
    `/api${path}`,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    const error = (await response.json()) as {
      error?: string;
      reason?: string;
      issues?: string[];
    };
    throw new Error(
      (error.reason && reasonLabels[error.reason]) ||
        error.issues?.join("、") ||
        error.error ||
        "通信に失敗しました",
    );
  }
  return response.json() as Promise<T>;
}
function InputValues({
  definition,
  stepId,
  input,
}: {
  definition: WorkflowDescription;
  stepId: string;
  input: Json;
}) {
  if (!input || typeof input !== "object") return <span>{String(input)}</span>;
  return (
    <>
      {Object.entries(input).map(([key, value]) => (
        <div key={key}>
          <span>{definition.steps[stepId]?.form[key]?.label ?? key}</span>
          <b>
            {typeof value === "object" ? JSON.stringify(value) : String(value)}
          </b>
        </div>
      ))}
    </>
  );
}
function Icon({
  name,
  size = 20,
}: {
  name:
    | "arrow"
    | "check"
    | "file"
    | "clock"
    | "return"
    | "plus"
    | "code"
    | "layers";
  size?: number;
}) {
  const paths = {
    arrow: (
      <>
        <path d="M5 12h14M13 6l6 6-6 6" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    file: (
      <>
        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
        <path d="M14 3v6h6M8 13h8M8 17h5" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    return: (
      <>
        <path d="m9 5-5 5 5 5M4 10h10a6 6 0 0 1 0 12" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    code: (
      <>
        <path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-12-2 18" />
      </>
    ),
    layers: (
      <>
        <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
function Timeline({
  definition,
  state,
}: {
  definition: WorkflowDescription;
  state: WorkflowState;
}) {
  return (
    <ol className="timeline">
      {getHistory(definition, state).map((event) => {
        const isReturn = event.type === "return";
        const title = isReturn
          ? `${event.from.title}から${event.to.title}へ差戻し`
          : event.type === "effect_succeeded"
            ? `${event.from.title}の処理が完了`
            : `${event.from.title}の入力を受理`;
        return (
          <li key={event.commandId} className={isReturn ? "returned" : ""}>
            <span className="timeline-dot">
              <Icon
                name={
                  isReturn
                    ? "return"
                    : event.type === "effect_succeeded"
                      ? "check"
                      : "file"
                }
                size={14}
              />
            </span>
            <div className="timeline-heading">
              <strong>{title}</strong>
              <time dateTime={event.occurredAt}>{date(event.occurredAt)}</time>
            </div>
            <span className="visit-tag">{event.from.visitId}</span>
            <span className="visit-tag">操作ユーザー {event.userId}</span>
            {event.type === "return" && event.reason && (
              <p className="return-reason">{event.reason}</p>
            )}
            {event.type === "complete" &&
              typeof event.input === "object" &&
              event.input !== null &&
              Object.keys(event.input).length > 0 && (
                <div className="history-input">
                  <InputValues
                    definition={definition}
                    stepId={event.from.stepId}
                    input={event.input}
                  />
                </div>
              )}
          </li>
        );
      })}
    </ol>
  );
}

type View = Extract<ReturnType<typeof inspect>, { status: "awaiting_input" }>;
function WorkflowForm({
  definition,
  view,
  isNew,
  busy,
  onSubmit,
  onReturn,
}: {
  definition: WorkflowDescription;
  view: View;
  isNew: boolean;
  busy: boolean;
  onSubmit: (input: Record<string, Json>, failFirst: boolean) => Promise<void>;
  onReturn: (target: string, reason: string) => Promise<void>;
}) {
  const current = view.current;
  const previous = view.latestInputs.find(
    (item) => item.stepId === current?.stepId,
  )?.input;
  const [fields, setFields] = useState<Record<string, string>>(() =>
    previous && typeof previous === "object"
      ? Object.fromEntries(
          Object.entries(previous).map(([key, value]) => [key, String(value)]),
        )
      : {},
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failFirst, setFailFirst] = useState(false);
  const [returning, setReturning] = useState(false);
  const [target, setTarget] = useState(
    view.availableActions.returnTo[0]?.stepId ?? "",
  );
  const [reason, setReason] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const input = Object.fromEntries(
      Object.entries(current.form).flatMap(([key, field]) => {
        const value = fields[key] ?? "";
        if (field.required === false && value === "") return [];
        return [
          [
            key,
            field.type === "number" && value.trim() !== ""
              ? Number(value)
              : value,
          ],
        ];
      }),
    );
    const result = v.safeParse(current.input, input);
    if (!result.success) {
      const issues: Record<string, string> = {};
      for (const issue of result.issues) {
        const key = issue.path?.[0]?.key;
        if (typeof key === "string") issues[key] = issue.message;
      }
      setErrors(issues);
      return;
    }
    setErrors({});
    // Send original schema INPUT; the server performs the authoritative transformation.
    await onSubmit(input, failFirst);
  }
  return (
    <>
      <div className="form-heading">
        <div className="form-icon">
          <Icon
            name={Object.keys(current.form).length ? "file" : "check"}
            size={22}
          />
        </div>
        <div>
          <h2>{isNew ? `新しい${definition.title}` : current.title}</h2>
          <p>
            {current.description ||
              "内容を確認し、次のステップに進んでください。"}
          </p>
        </div>
      </div>
      {view.latestInputs
        .filter(
          (item) =>
            item.stepId !== current.stepId &&
            typeof item.input === "object" &&
            item.input !== null &&
            Object.keys(item.input).length > 0,
        )
        .map((item) => (
          <div className="request-summary" key={item.stepId}>
            <div className="summary-label">{item.title}の入力内容</div>
            <div className="history-input">
              <InputValues
                definition={definition}
                stepId={item.stepId}
                input={item.input}
              />
            </div>
          </div>
        ))}
      <form onSubmit={(event) => void submit(event)} noValidate>
        {Object.entries(current.form).map(([key, field]) => (
          <div className="field" key={key}>
            <label htmlFor={key}>
              {field.label}
              <span
                className={field.required === false ? "optional" : "required"}
              >
                {field.required === false ? "任意" : "必須"}
              </span>
            </label>
            {field.type === "textarea" ? (
              <textarea
                id={key}
                value={fields[key] ?? ""}
                onChange={(event) =>
                  setFields({ ...fields, [key]: event.target.value })
                }
                placeholder={field.placeholder}
                aria-invalid={!!errors[key]}
                aria-describedby={`${key}-hint`}
                disabled={busy}
                rows={3}
              />
            ) : (
              <input
                id={key}
                type={field.type ?? "text"}
                value={fields[key] ?? ""}
                onChange={(event) =>
                  setFields({ ...fields, [key]: event.target.value })
                }
                placeholder={field.placeholder}
                aria-invalid={!!errors[key]}
                aria-describedby={`${key}-hint`}
                disabled={busy}
              />
            )}
            <p
              id={`${key}-hint`}
              className={errors[key] ? "field-error" : "field-hint"}
            >
              {errors[key] ?? field.description}
            </p>
          </div>
        ))}
        {Object.keys(current.form).length > 0 && (
          <button
            type="button"
            className="sample-button"
            onClick={() => {
              setFields(
                Object.fromEntries(
                  Object.entries(current.form).map(([key, field]) => [
                    key,
                    String(field.example ?? ""),
                  ]),
                ),
              );
              setErrors({});
            }}
          >
            サンプルデータを入力
            <Icon name="arrow" size={14} />
          </button>
        )}
        {isNew && definition.steps[current.stepId]?.hasEffect && (
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={failFirst}
              onChange={(event) => setFailFirst(event.target.checked)}
            />
            <span>
              初回の副作用を一度だけ失敗させる
              <small>{runtimeName} での自動再試行を確認できます</small>
            </span>
          </label>
        )}
        <div className="form-actions">
          {view.availableActions.returnTo.length > 0 ? (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setReturning(!returning)}
            >
              <Icon name="return" size={16} />
              差戻し
            </button>
          ) : (
            <span className="save-note">
              <span className="live-dot" />
              入力内容はスキーマで検証されます
            </span>
          )}
          <button
            type="submit"
            className="primary"
            disabled={busy || !view.availableActions.complete}
          >
            {busy && <span className="spinner" />}
            {isNew ? "ワークフローを開始" : current.actionLabel}
            <Icon name="arrow" size={17} />
          </button>
        </div>
      </form>
      {returning && (
        <form
          className="return-form"
          onSubmit={(event) => {
            event.preventDefault();
            void onReturn(target, reason);
          }}
        >
          <h3>過去のステップへ差戻し</h3>
          <div className="field">
            <label htmlFor="return-target">差戻し先</label>
            <select
              id="return-target"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            >
              {view.availableActions.returnTo.map((item) => (
                <option key={item.stepId} value={item.stepId}>
                  {item.title}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="return-reason">
              理由<span className="optional">任意</span>
            </label>
            <textarea
              id="return-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="修正してほしい内容を入力してください"
              rows={3}
            />
          </div>
          <div className="return-actions">
            <button
              type="button"
              className="text-button"
              onClick={() => setReturning(false)}
            >
              キャンセル
            </button>
            <button
              type="submit"
              className="return-submit"
              disabled={
                busy ||
                !view.availableActions.returnTo.some(
                  (item) => item.stepId === target,
                )
              }
            >
              差し戻す
              <Icon name="return" size={15} />
            </button>
          </div>
        </form>
      )}
    </>
  );
}

function App() {
  const [instances, setInstances] = useState<InstanceSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get("instance"),
  );
  const [workflowName, setWorkflowName] = useState(
    () =>
      new URLSearchParams(location.search).get("workflow") ??
      workflows[0]?.name ??
      "",
  );
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"history" | "effects" | "data">("history");
  const [dataTab, setDataTab] = useState<"state" | "payload">("state");
  useEffect(() => {
    let active = true,
      inFlight = false;
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      try {
        const [list, item] = await Promise.all([
          api<InstanceSummary[]>("/instances"),
          selectedId
            ? api<InstanceDetail>(`/instances/${selectedId}`)
            : Promise.resolve(null),
        ]);
        if (active) {
          setInstances(list);
          setDetail((previous) =>
            previous &&
            item &&
            previous.id === item.id &&
            previous.state.history.length > item.state.history.length
              ? previous
              : item,
          );
        }
      } catch (err) {
        if (active)
          setError(
            err instanceof Error ? err.message : "読み込みに失敗しました",
          );
      } finally {
        inFlight = false;
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId]);
  const definition =
    getWorkflow(detail?.state.workflowName ?? workflowName) ?? fallbackWorkflow;
  const view = inspect(definition, detail?.state ?? initialState(definition));
  const current = view.current;
  const isComplete = view.status === "completed";
  const activeIndex = current
    ? definition.order.indexOf(current.stepId)
    : definition.order.length;
  const visibleInstances = instances.filter(
    (item) => item.state.workflowName === definition.name,
  );
  const status = detail ? statusOf(definition, detail.state) : null;
  function select(name: string, id: string | null = null) {
    setWorkflowName(name);
    setSelectedId(id);
    setDetail(null);
    setError("");
    const url = new URL(location.href);
    url.searchParams.set("workflow", name);
    if (id) url.searchParams.set("instance", id);
    else url.searchParams.delete("instance");
    history.replaceState(null, "", url);
  }
  async function send(command: object) {
    if (!selectedId) return;
    const result = await api<{ commandId: string }>(
      nodeDemo ? "/commands" : `/instances/${selectedId}/commands`,
      nodeDemo ? { ...command, instanceId: selectedId } : command,
    );
    for (let attempt = 0; attempt < 60; attempt++) {
      const receipt = await api<{ type: string; reason?: string }>(
        `/instances/${selectedId}/receipts?commandId=${result.commandId}`,
      );
      if (receipt.type === "rejected")
        throw new Error(
          reasonLabels[receipt.reason ?? ""] ?? "操作を受理できませんでした",
        );
      if (receipt.type === "accepted") {
        setDetail(await api<InstanceDetail>(`/instances/${selectedId}`));
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
    throw new Error(
      "受付に時間がかかっています。履歴を確認してから再操作してください。",
    );
  }
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "処理に失敗しました");
    } finally {
      setBusy(false);
    }
  }
  async function submit(input: Record<string, Json>, failFirstEffect: boolean) {
    await perform(async () => {
      if (!selectedId) {
        const result = await api<{ id: string }>("/instances", {
          workflowName: definition.name,
          input,
          failFirstEffect,
        });
        select(definition.name, result.id);
      } else
        await send({
          type: "complete",
          commandId: crypto.randomUUID(),
          expectedVisitId: current?.visit.id,
          stepId: current?.stepId,
          input,
        });
    });
  }
  async function returnStep(target: string, reason: string) {
    await perform(() =>
      send({
        type: "return",
        target,
        reason,
        commandId: crypto.randomUUID(),
        expectedVisitId: current?.visit.id,
      }),
    );
  }

  return (
    <div className="app">
      <header className="topbar">
        <a href="/" className="brand">
          <span className="brand-mark">
            <Icon name="layers" size={22} />
          </span>
          woflw
          <span className="brand-divider" />
          <span className="brand-subtitle">Workflow playground</span>
        </a>
        <div className="environment">
          <span className="live-dot" />
          ローカル環境<span className="env-divider">/</span>
          <span>{runtimeName}</span>
        </div>
      </header>
      <div className="shell">
        <aside className="sidebar">
          <div className="workspace-label">WORKSPACE</div>
          <div className="workspace">
            <span className="workspace-avatar">W</span>
            <div>
              <strong>ワークフローを試す</strong>
              <span>開発用プレイグラウンド</span>
            </div>
          </div>
          <div className="sidebar-separator" />
          <div className="section-label">ワークフロー</div>
          {workflows.map((item) => (
            <button
              type="button"
              key={item.name}
              className={`workflow-nav ${definition.name === item.name ? "selected" : ""}`}
              onClick={() => select(item.name)}
              disabled={busy}
            >
              <Icon name="file" size={18} />
              <strong>{item.title}</strong>
              <span>{item.order.length}</span>
            </button>
          ))}
          <div className="runs-heading">
            <span className="section-label">申請一覧</span>
            <span>{visibleInstances.length}</span>
          </div>
          <button
            type="button"
            className={`new-request ${!selectedId ? "selected" : ""}`}
            onClick={() => select(definition.name)}
            disabled={busy}
          >
            <Icon name="plus" size={16} />
            新しい申請
          </button>
          <div className="run-list">
            {visibleInstances.length === 0 && (
              <p className="no-runs">
                開始した申請が
                <br />
                ここに表示されます。
              </p>
            )}
            {visibleInstances.map((item) => {
              const s = statusOf(definition, item.state);
              return (
                <button
                  type="button"
                  className={`run-item ${selectedId === item.id ? "selected" : ""}`}
                  key={item.id}
                  onClick={() => select(item.state.workflowName, item.id)}
                  disabled={busy}
                >
                  <span className="run-title">
                    {definition.title} #{item.id.slice(0, 6)}
                  </span>
                  <span className="run-meta">
                    <span className={`tiny-dot ${s.className}`} />
                    {s.text}
                    <time>{date(item.createdAt).slice(0, 11)}</time>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="sidebar-footer">
            <Icon name="code" size={17} />
            <div>
              Valibot × {nodeDemo ? "Node.js" : "Workflows"}
              <span>検証から実行まで、ひとつの定義で。</span>
            </div>
          </div>
        </aside>
        <main>
          <div className="breadcrumb">
            プレイグラウンド<span>/</span>
            {definition.title}
          </div>
          <div className="page-heading">
            <div>
              <div className="eyebrow">WORKFLOW PLAYGROUND</div>
              <h1>{definition.title}</h1>
              <p>{definition.description}</p>
            </div>
            <span className="definition-badge">
              <span />
              {definition.name}
            </span>
          </div>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError("")}
                aria-label="エラーを閉じる"
              >
                ×
              </button>
            </div>
          )}
          <div
            className="stepper"
            style={{
              gridTemplateColumns: `repeat(${definition.order.length}, minmax(0, 1fr))`,
            }}
          >
            {definition.order.map((id, index) => (
              <div
                key={id}
                className={`step ${isComplete || index < activeIndex ? "done" : index === activeIndex ? "current" : ""}`}
              >
                <span className="step-number">
                  {isComplete || index < activeIndex ? (
                    <Icon name="check" size={17} />
                  ) : (
                    String(index + 1).padStart(2, "0")
                  )}
                </span>
                <div>
                  <strong>{definition.steps[id]?.title || id}</strong>
                  <span>{definition.steps[id]?.description}</span>
                </div>
                {index < definition.order.length - 1 && (
                  <div className="step-line" />
                )}
              </div>
            ))}
          </div>
          <div className="content-grid">
            <section className="form-panel panel">
              <div className="panel-topline">
                <span className="section-label">
                  {selectedId ? "CURRENT STEP" : "START A WORKFLOW"}
                </span>
                {status ? (
                  <span className={`badge ${status.className}`}>
                    <span />
                    {status.text}
                  </span>
                ) : (
                  <span className="badge neutral">新規申請</span>
                )}
              </div>
              {selectedId && !detail ? (
                <div className="loading">
                  <span className="spinner" />
                  申請を読み込んでいます
                </div>
              ) : view.status === "completed" ? (
                <div className="completed-view">
                  <div className="success-icon">
                    <Icon name="check" size={32} />
                  </div>
                  <h2>{definition.title}が完了しました</h2>
                  <p>
                    各ステップの入力と差戻しの経緯は、
                    <br />
                    履歴から確認できます。
                  </p>
                  <button
                    className="primary"
                    type="button"
                    onClick={() => select(definition.name)}
                  >
                    新しい申請を作成
                    <Icon name="plus" size={17} />
                  </button>
                </div>
              ) : view.status === "awaiting_effect" ? (
                <div className="processing-view">
                  <span className="large-spinner" />
                  <h2>{view.current.title}の処理を実行しています</h2>
                  <p>
                    入力は受理済みです。副作用の実行が成功すると、
                    <br />
                    自動的に次のステップに進みます。
                  </p>
                  <span className="processing-detail">
                    <Icon name="code" size={15} />
                    {nodeDemo
                      ? view.pendingEffects[0].id
                      : `step.do("${view.pendingEffects[0].id}")`}
                  </span>
                  <p className="muted-small">
                    失敗した処理は同じ ID で自動再試行されます。
                  </p>
                </div>
              ) : (
                <WorkflowForm
                  key={`${definition.name}:${current?.visit.id}:${selectedId}`}
                  definition={definition}
                  view={view}
                  isNew={!selectedId}
                  busy={busy}
                  onSubmit={submit}
                  onReturn={returnStep}
                />
              )}
              {selectedId && (
                <div className="instance-footer">
                  <span>INSTANCE</span>
                  <code>{selectedId}</code>
                  <span className="runtime-status">
                    {detail?.runtimeStatus ?? "…"}
                  </span>
                </div>
              )}
            </section>
            <section className="history-panel panel">
              <div
                className="history-tabs"
                role="tablist"
                aria-label="実行情報"
              >
                {(
                  [
                    { id: "history", label: "操作履歴", icon: "clock" },
                    { id: "effects", label: "副作用", icon: "layers" },
                    { id: "data", label: "実行データ", icon: "code" },
                  ] as const
                ).map((item) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === item.id}
                    className={tab === item.id ? "selected" : ""}
                    key={item.id}
                    onClick={() => setTab(item.id)}
                  >
                    <Icon name={item.icon} size={16} />
                    {item.label}
                    {item.id === "history" && detail && (
                      <span>{detail.state.history.length}</span>
                    )}
                  </button>
                ))}
              </div>
              {!detail ? (
                <div className="empty-history">
                  <div className="empty-icon">
                    <Icon name="clock" size={27} />
                  </div>
                  <h3>ここに、申請の歩みが残ります</h3>
                  <p>
                    ワークフローを開始すると、入力や承認、
                    <br />
                    差戻しの履歴が日時とともに表示されます。
                  </p>
                  <div className="empty-line" />
                  <div className="empty-line short" />
                </div>
              ) : tab === "history" ? (
                <>
                  <div className="history-intro">
                    <span>ACTIVITY LOG</span>
                    <span>日時は端末のタイムゾーンで表示</span>
                  </div>
                  <Timeline definition={definition} state={detail.state} />
                </>
              ) : tab === "effects" ? (
                <div className="effects-list">
                  <p className="tab-description">
                    {nodeDemo
                      ? "バックグラウンド処理が SQLite に保存した実行記録です。"
                      : "実際の step.do() 内で実行した処理です。"}
                    <br />
                    同じ副作用 ID の記録は一度だけ保存されます。
                  </p>
                  {detail.effects.map((effect) => (
                    <article key={effect.effectId} className="effect-item">
                      <span className="effect-check">
                        <Icon name="check" size={16} />
                      </span>
                      <div>
                        <strong>
                          {definition.steps[effect.stepId]?.title ||
                            effect.stepId}
                          の副作用
                        </strong>
                        <code>{effect.effectId}</code>
                        <time>{date(effect.occurredAt)}</time>
                        <pre>{JSON.stringify(effect.input, null, 2)}</pre>
                      </div>
                    </article>
                  ))}
                  {detail.effects.length === 0 && (
                    <p className="muted-small">
                      副作用の実行記録はまだありません。
                    </p>
                  )}
                </div>
              ) : (
                <div className="data-view">
                  <div className="data-switch">
                    <button
                      type="button"
                      className={dataTab === "state" ? "selected" : ""}
                      onClick={() => setDataTab("state")}
                    >
                      現在の状態
                    </button>
                    <button
                      type="button"
                      className={dataTab === "payload" ? "selected" : ""}
                      onClick={() => setDataTab("payload")}
                    >
                      開始ペイロード
                    </button>
                  </div>
                  <p className="tab-description">
                    {dataTab === "state"
                      ? `${storageName} に保存した状態です。再読み込み後も復元されます。`
                      : nodeDemo
                        ? "HTTP サーバーが初回入力を受理して SQLite に保存した状態です。"
                        : "Worker が入力を受理し、WORKFLOW.create() に渡した開始状態です。"}
                  </p>
                  <pre>
                    {JSON.stringify(
                      dataTab === "state"
                        ? detail.state
                        : {
                            initialState: detail.initialState,
                            failFirstEffect: detail.failFirstEffect,
                          },
                      null,
                      2,
                    )}
                  </pre>
                </div>
              )}
            </section>
          </div>
          <div className="architecture">
            <div>
              <span className="architecture-number">01</span>
              <strong>{nodeDemo ? "HTTP サーバー" : "Worker"}</strong>
              <span>入力を検証・受理</span>
            </div>
            <Icon name="arrow" size={16} />
            <div>
              <span className="architecture-number">02</span>
              <strong>{nodeDemo ? "バックグラウンド処理" : "Workflows"}</strong>
              <span>
                {nodeDemo ? "副作用を実行・再試行" : "副作用を実行・入力を待機"}
              </span>
            </div>
            <Icon name="arrow" size={16} />
            <div>
              <span className="architecture-number">03</span>
              <strong>{storageName}</strong>
              <span>状態と履歴を保存</span>
            </div>
            <span className="architecture-note">
              実際のローカルランタイムで動作
            </span>
          </div>
          <footer className="page-footer">
            <span>woflw playground</span>
            <span>
              副作用はデモ用の実行記録です。外部への支払・ファイル保存は行いません。
            </span>
          </footer>
        </main>
      </div>
    </div>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing root element");
createRoot(root).render(<App />);
