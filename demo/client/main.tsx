import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as v from "valibot";
import type { HistoryEntry, Json, WorkflowState } from "../../src/workflow.ts";
import { completionSchema, requestSchema, stepInfo } from "../shared/schema.ts";
import type { InstanceDetail, InstanceSummary } from "../shared/types.ts";
import "./style.css";

type Fields = Record<string, string>;
const emptyFields: Fields = {
  documentKey: "",
  destination: "",
  scannedDocumentKey: "",
};
const steps = ["request", "approval", "completion"] as const;
const fieldsByStep = {
  request: [
    {
      key: "documentKey",
      label: "申請書類のキー",
      placeholder: "documents/契約書.pdf",
      hint: "保存済み書類を識別するキーを入力します。",
    },
    {
      key: "destination",
      label: "提出先",
      placeholder: "例：株式会社サンプル",
      hint: "捺印した書類の提出先を指定します。",
    },
  ],
  approval: [],
  completion: [
    {
      key: "scannedDocumentKey",
      label: "捺印済み書類のキー",
      placeholder: "documents/契約書_捺印済み.pdf",
      hint: "捺印済み書類を識別するキーを入力します。",
    },
  ],
};
const reasonLabels: Record<string, string> = {
  stale_visit:
    "状態が更新されました。内容を確認して、もう一度操作してください。",
  duplicate_command: "この操作はすでに受け付けています。",
  effect_pending: "副作用を実行中です。完了するまでお待ちください。",
  invalid_input: "入力内容を確認してください。",
  workflow_completed: "このワークフローは完了しています。",
};
function stepLabel(id: string | undefined) {
  return id && Object.hasOwn(stepInfo, id)
    ? stepInfo[id as keyof typeof stepInfo].label
    : (id ?? "—");
}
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
function valueAt(input: Json | undefined, key: string) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "—";
  const value = input[key];
  return typeof value === "string" ? value : "—";
}
function statusOf(state: WorkflowState) {
  if (state.status === "completed")
    return { text: "完了", className: "success" };
  const visit = state.visits.at(-1);
  return visit?.status === "awaiting_effect"
    ? { text: "処理中", className: "processing" }
    : { text: `${stepLabel(visit?.stepId)}待ち`, className: "active" };
}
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
function Timeline({ state }: { state: WorkflowState }) {
  const visits = new Map(state.visits.map((visit) => [visit.id, visit]));
  return (
    <ol className="timeline">
      {state.history.map((event: HistoryEntry) => {
        const visit = visits.get(event.expectedVisitId);
        const isReturn = event.type === "return";
        const title = isReturn
          ? `${stepLabel(visit?.stepId)}から${stepLabel(event.nextVisitId ? visits.get(event.nextVisitId)?.stepId : undefined)}へ差戻し`
          : event.type === "effect_succeeded"
            ? `${stepLabel(visit?.stepId)}の処理が完了`
            : `${stepLabel(visit?.stepId)}の入力を受理`;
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
            <span className="visit-tag">{event.expectedVisitId}</span>
            {event.reason && <p className="return-reason">{event.reason}</p>}
            {event.type === "complete" &&
              visit?.input &&
              typeof visit.input === "object" &&
              Object.keys(visit.input).length > 0 && (
                <div className="history-input">
                  {Object.entries(visit.input).map(([key, val]) => (
                    <div key={key}>
                      <span>
                        {fieldsByStep.request
                          .concat(fieldsByStep.completion)
                          .find((field) => field.key === key)?.label ?? key}
                      </span>
                      <b>{String(val)}</b>
                    </div>
                  ))}
                </div>
              )}
          </li>
        );
      })}
    </ol>
  );
}

function App() {
  const [instances, setInstances] = useState<InstanceSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    new URLSearchParams(location.search).get("instance"),
  );
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const [fields, setFields] = useState<Fields>(emptyFields);
  const [errors, setErrors] = useState<Fields>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [failFirst, setFailFirst] = useState(false);
  const [returning, setReturning] = useState(false);
  const [returnTarget, setReturnTarget] = useState("request");
  const [returnReason, setReturnReason] = useState("");
  const [tab, setTab] = useState<"history" | "effects" | "data">("history");
  const [dataTab, setDataTab] = useState<"state" | "payload">("state");

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const refresh = async () => {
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
          setDetail(item);
        }
      } catch (err) {
        if (active)
          setError(
            err instanceof Error ? err.message : "読み込みに失敗しました",
          );
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId]);

  function select(id: string | null) {
    setSelectedId(id);
    setDetail(null);
    setFields(emptyFields);
    setErrors({});
    setError("");
    setReturning(false);
    const url = new URL(location.href);
    if (id) url.searchParams.set("instance", id);
    else url.searchParams.delete("instance");
    history.replaceState(null, "", url);
  }
  const current = detail?.state.visits.at(-1);
  const currentStep = !selectedId ? "request" : current?.stepId;
  const editableStep =
    currentStep === "request" ||
    currentStep === "approval" ||
    currentStep === "completion"
      ? currentStep
      : "request";
  const activeIndex = steps.indexOf(editableStep);
  const isComplete = detail?.state.status === "completed";
  const isProcessing = current?.status === "awaiting_effect";
  const latestRequest = detail?.state.visits
    .filter((visit) => visit.stepId === "request" && visit.input !== undefined)
    .at(-1);
  const status = detail ? statusOf(detail.state) : null;

  function checkedInput(): Fields | null {
    const input = Object.fromEntries(
      fieldsByStep[editableStep].map(({ key }) => [key, fields[key] ?? ""]),
    );
    const schema =
      editableStep === "request"
        ? requestSchema
        : editableStep === "completion"
          ? completionSchema
          : v.object({});
    const result = v.safeParse(schema, input);
    if (result.success) {
      setErrors({});
      return input;
    }
    const issues: Fields = {};
    for (const issue of result.issues) {
      const key = issue.path?.[0]?.key;
      if (typeof key === "string") issues[key] = issue.message;
    }
    setErrors(issues);
    return null;
  }
  async function send(command: unknown) {
    if (!selectedId) return;
    const result = await api<{ commandId: string }>(
      `/instances/${selectedId}/commands`,
      command,
    );
    for (let attempt = 0; attempt < 30; attempt++) {
      const receipt = await api<{ type: string; reason?: string }>(
        `/instances/${selectedId}/receipts?commandId=${result.commandId}`,
      );
      if (receipt.type === "rejected")
        throw new Error(
          reasonLabels[receipt.reason ?? ""] ?? "操作を受理できませんでした",
        );
      if (receipt.type === "accepted") {
        setDetail(await api<InstanceDetail>(`/instances/${selectedId}`));
        setReturning(false);
        setFields(emptyFields);
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 250));
    }
    throw new Error(
      "受付に時間がかかっています。履歴を確認してから再操作してください。",
    );
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const input = checkedInput();
    if (!input) return;
    setBusy(true);
    setError("");
    try {
      if (!selectedId) {
        const result = await api<{ id: string }>("/instances", {
          workflowName: "seal-request",
          input,
          failFirstEffect: failFirst,
        });
        select(result.id);
      } else {
        await send({
          type: "complete",
          commandId: crypto.randomUUID(),
          expectedVisitId: current?.id,
          stepId: editableStep,
          input,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "処理に失敗しました");
    } finally {
      setBusy(false);
    }
  }
  async function returnStep(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await send({
        type: "return",
        commandId: crypto.randomUUID(),
        expectedVisitId: current?.id,
        target: returnTarget,
        reason: returnReason,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "差戻しに失敗しました");
    } finally {
      setBusy(false);
    }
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
          <span>Cloudflare Workflows</span>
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
          <div className="workflow-nav">
            <Icon name="file" size={18} />
            <strong>捺印申請</strong>
            <span>3</span>
          </div>
          <div className="runs-heading">
            <span className="section-label">申請一覧</span>
            <span>{instances.length}</span>
          </div>
          <button
            type="button"
            className={`new-request ${!selectedId ? "selected" : ""}`}
            onClick={() => select(null)}
          >
            <Icon name="plus" size={16} />
            新しい申請
          </button>
          <div className="run-list">
            {instances.length === 0 && (
              <p className="no-runs">
                開始した申請が
                <br />
                ここに表示されます。
              </p>
            )}
            {instances.map((instance) => {
              const s = statusOf(instance.state);
              const first = instance.state.visits.find(
                (visit) => visit.stepId === "request",
              );
              return (
                <button
                  type="button"
                  className={`run-item ${selectedId === instance.id ? "selected" : ""}`}
                  key={instance.id}
                  onClick={() => select(instance.id)}
                >
                  <span className="run-title">
                    {valueAt(first?.input, "destination")}
                  </span>
                  <span className="run-meta">
                    <span className={`tiny-dot ${s.className}`} />
                    {s.text}
                    <time>{date(instance.createdAt).slice(0, 11)}</time>
                  </span>
                </button>
              );
            })}
          </div>
          <div className="sidebar-footer">
            <Icon name="code" size={17} />
            <div>
              Valibot × Workflows<span>検証から実行まで、ひとつの定義で。</span>
            </div>
          </div>
        </aside>
        <main>
          <div className="breadcrumb">
            プレイグラウンド<span>/</span>捺印申請
          </div>
          <div className="page-heading">
            <div>
              <div className="eyebrow">SEAL REQUEST</div>
              <h1>捺印申請</h1>
              <p>申請から承認、完了報告までの流れを実際に試せます。</p>
            </div>
            <span className="definition-badge">
              <span />
              seal-request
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
          <div className="stepper">
            {steps.map((id, index) => (
              <div
                key={id}
                className={`step ${isComplete || index < activeIndex ? "done" : index === activeIndex ? "current" : ""}`}
              >
                <span className="step-number">
                  {isComplete || index < activeIndex ? (
                    <Icon name="check" size={17} />
                  ) : (
                    `0${index + 1}`
                  )}
                </span>
                <div>
                  <strong>{stepInfo[id].label}</strong>
                  <span>{stepInfo[id].description}</span>
                </div>
                {index < 2 && <div className="step-line" />}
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
              ) : isComplete ? (
                <div className="completed-view">
                  <div className="success-icon">
                    <Icon name="check" size={32} />
                  </div>
                  <h2>すべてのステップが完了しました</h2>
                  <p>
                    捺印済み書類の登録が完了しました。
                    <br />
                    各ステップの入力と差戻しの経緯は、履歴から確認できます。
                  </p>
                  <button
                    className="primary"
                    type="button"
                    onClick={() => select(null)}
                  >
                    新しい申請を作成
                    <Icon name="plus" size={17} />
                  </button>
                </div>
              ) : isProcessing ? (
                <div className="processing-view">
                  <span className="large-spinner" />
                  <h2>{stepLabel(currentStep)}の処理を実行しています</h2>
                  <p>
                    入力は受理済みです。副作用の実行が成功すると、
                    <br />
                    自動的に次のステップに進みます。
                  </p>
                  <span className="processing-detail">
                    <Icon name="code" size={15} />
                    step.do("{current?.effect?.id}")
                  </span>
                  <p className="muted-small">
                    失敗した処理は同じ ID で自動再試行されます。
                  </p>
                </div>
              ) : (
                <>
                  <div className="form-heading">
                    <div className="form-icon">
                      <Icon
                        name={editableStep === "approval" ? "check" : "file"}
                        size={22}
                      />
                    </div>
                    <div>
                      <h2>
                        {!selectedId
                          ? "新しい捺印申請"
                          : editableStep === "request"
                            ? "申請内容を修正"
                            : editableStep === "approval"
                              ? "申請を承認"
                              : "完了報告"}
                      </h2>
                      <p>
                        {editableStep === "approval"
                          ? "申請内容を確認し、承認または差戻しを行ってください。"
                          : "必要な情報を入力して、次のステップに進んでください。"}
                      </p>
                    </div>
                  </div>
                  {latestRequest && editableStep !== "request" && (
                    <div className="request-summary">
                      <div className="summary-label">申請内容</div>
                      <dl>
                        <div>
                          <dt>申請書類</dt>
                          <dd>{valueAt(latestRequest.input, "documentKey")}</dd>
                        </div>
                        <div>
                          <dt>提出先</dt>
                          <dd>{valueAt(latestRequest.input, "destination")}</dd>
                        </div>
                      </dl>
                    </div>
                  )}
                  <form onSubmit={(event) => void submit(event)} noValidate>
                    {fieldsByStep[editableStep].map((field) => (
                      <div className="field" key={field.key}>
                        <label htmlFor={field.key}>
                          {field.label}
                          <span className="required">必須</span>
                        </label>
                        <input
                          id={field.key}
                          value={fields[field.key] ?? ""}
                          onChange={(event) =>
                            setFields({
                              ...fields,
                              [field.key]: event.target.value,
                            })
                          }
                          placeholder={field.placeholder}
                          aria-invalid={!!errors[field.key]}
                          aria-describedby={`${field.key}-hint`}
                          disabled={busy}
                        />
                        <p
                          id={`${field.key}-hint`}
                          className={
                            errors[field.key] ? "field-error" : "field-hint"
                          }
                        >
                          {errors[field.key] ?? field.hint}
                        </p>
                      </div>
                    ))}
                    {!selectedId && (
                      <>
                        <button
                          type="button"
                          className="sample-button"
                          onClick={() => {
                            setFields({
                              documentKey: "documents/業務委託契約書.pdf",
                              destination: "株式会社サンプル",
                              scannedDocumentKey: "",
                            });
                            setErrors({});
                          }}
                        >
                          サンプルデータを入力
                          <Icon name="arrow" size={14} />
                        </button>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={failFirst}
                            onChange={(event) =>
                              setFailFirst(event.target.checked)
                            }
                          />
                          <span>
                            初回の副作用を一度だけ失敗させる
                            <small>Workflows の自動再試行を確認できます</small>
                          </span>
                        </label>
                      </>
                    )}
                    <div className="form-actions">
                      {selectedId && activeIndex > 0 ? (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => {
                            setReturning(!returning);
                            setReturnTarget("request");
                          }}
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
                      <button type="submit" className="primary" disabled={busy}>
                        {busy ? <span className="spinner" /> : null}
                        {!selectedId
                          ? "ワークフローを開始"
                          : editableStep === "approval"
                            ? "承認して次へ"
                            : editableStep === "completion"
                              ? "完了報告を提出"
                              : "再申請する"}
                        <Icon name="arrow" size={17} />
                      </button>
                    </div>
                  </form>
                  {returning && (
                    <form
                      className="return-form"
                      onSubmit={(event) => void returnStep(event)}
                    >
                      <h3>過去のステップへ差戻し</h3>
                      <div className="field">
                        <label htmlFor="return-target">差戻し先</label>
                        <select
                          id="return-target"
                          value={returnTarget}
                          onChange={(event) =>
                            setReturnTarget(event.target.value)
                          }
                        >
                          {steps.slice(0, activeIndex).map((id) => (
                            <option key={id} value={id}>
                              {stepInfo[id].label}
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
                          value={returnReason}
                          onChange={(event) =>
                            setReturnReason(event.target.value)
                          }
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
                          disabled={busy}
                        >
                          差し戻す
                          <Icon name="return" size={15} />
                        </button>
                      </div>
                    </form>
                  )}
                </>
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
                  <Timeline state={detail.state} />
                </>
              ) : tab === "effects" ? (
                <div className="effects-list">
                  <p className="tab-description">
                    実際の step.do() 内で実行した処理です。
                    <br />
                    同じ副作用 ID の記録は一度だけ保存されます。
                  </p>
                  {detail.effects.map((effect) => (
                    <article key={effect.effectId} className="effect-item">
                      <span className="effect-check">
                        <Icon name="check" size={16} />
                      </span>
                      <div>
                        <strong>{stepLabel(effect.stepId)}の副作用</strong>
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
                      ? "D1 に保存された表示用の状態。再読み込み後も復元されます。"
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
              <strong>Worker</strong>
              <span>入力を検証・受理</span>
            </div>
            <Icon name="arrow" size={16} />
            <div>
              <span className="architecture-number">02</span>
              <strong>Workflows</strong>
              <span>副作用を実行・入力を待機</span>
            </div>
            <Icon name="arrow" size={16} />
            <div>
              <span className="architecture-number">03</span>
              <strong>D1</strong>
              <span>状態と履歴を保存</span>
            </div>
            <span className="architecture-note">
              実際のローカルランタイムで動作
            </span>
          </div>
          <footer className="page-footer">
            <span>woflw playground</span>
            <span>
              書類はキーのみを扱います。ファイルのアップロード・実際の捺印処理は行いません。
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
