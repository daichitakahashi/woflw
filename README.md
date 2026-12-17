# woflw

Valibot と TypeScript でワークフローを定義します。同じ定義をバックエンドでの状態遷移と、フロントエンドでのフォーム表示に使えます。

このリポジトリでは `pnpm install` 後に `woflw` から公開 API を読み込めます。

## 1. ワークフローを定義する

バックエンドとフロントエンドから読み込めるファイルに、ステップを実行順に並べます。`step` の第1引数は同期の Valibot スキーマ、第2引数は表示情報や実行オプションです。経費精算の例では、申請の後に承認し、承認時に記録処理を実行します。

```ts
// expense.ts
import * as v from "valibot";
import { workflow } from "woflw";

export const expense = workflow(({ step }) => ({
  name: "expense",
  title: "経費精算",
  steps: {
    request: step(v.object({ amount: v.pipe(v.number(), v.integer(), v.minValue(1)) }), {
      title: "申請",
      actionLabel: "申請する",
      form: { amount: { label: "金額（円）", type: "number" } },
    }),
    approve: step(v.object({}), {
      title: "承認",
      actionLabel: "承認する",
      effect: true,
    }),
  },
}));

export type RequestInput = v.InferInput<typeof expense.steps.request.input>;
export type ExpenseAction = {
  commandId: string;
  visitId: string;
} & (
  | { action: "submit"; stepId: "request"; input: RequestInput }
  | { action: "submit"; stepId: "approve"; input: v.InferInput<typeof expense.steps.approve.input> }
  | { action: "return"; targetStepId: "request"; reason?: string }
);
```

`form` は画面の表示設定です。入力の検証と変換はスキーマで定義します。

## 2. バックエンドで実行する

`withHandlers<Context>` で、`effect: true` のステップに実行ハンドラーを登録します。ハンドラーには現在の入力 `input`、完了済みステップの入力を参照する `inputs`、アプリが渡す依存関係 `context` が渡ります。

`ExpenseAction` はこのアプリのリクエスト型です。サーバーでは `definition.complete` と `definition.return` でコマンドを組み立てます。`transition` の第3引数は `Command<typeof definition>` で、ステップ ID と入力の組み合わせを型検査します。[公開型と検証の実装](src/workflow.ts)

```ts
// expense.server.ts
import {
  effectSucceeded,
  executeEffect,
  inspect,
  start,
  transition,
  type EffectSuccess,
  type WorkflowState,
} from "woflw";
import { expense, type ExpenseAction, type RequestInput } from "./expense.ts";

type Context = { recordApproval: (amount: number) => Promise<void> };

const definition = expense.withHandlers<Context>({
  approve: async ({ inputs, context }) => {
    const request = inputs.latest("request");
    if (!request) throw new Error("申請が見つかりません");
    await context.recordApproval(request.amount);
  },
});

export function startExpense(input: RequestInput, userId: string) {
  return start(definition, input, {
    userId,
    commandId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
  });
}

export function submitExpense(
  state: WorkflowState,
  request: ExpenseAction,
  userId: string,
) {
  const metadata = {
    commandId: request.commandId,
    expectedVisitId: request.visitId,
    userId,
    occurredAt: new Date().toISOString(),
  };
  const command = request.action === "return"
    ? definition.return(request.targetStepId, metadata, request.reason)
    : request.stepId === "request"
      ? definition.complete("request", request.input, metadata)
      : definition.complete("approve", request.input, metadata);
  return transition(definition, state, command);
}

export async function runPendingApproval(state: WorkflowState, context: Context) {
  const view = inspect(definition, state);
  if (view.status !== "awaiting_effect") return;

  const [effect] = view.pendingEffects;
  await executeEffect(definition, state, context);
  const notification: EffectSuccess = {
    type: "effect_succeeded",
    effectId: effect.id,
    expectedVisitId: effect.visitId,
    commandId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
  };
  return effectSucceeded(definition, state, notification);
}
```

1. 開始リクエストでは `startExpense` に初回入力と認証済みユーザーの ID を渡します。受理したら、インスタンス ID と `result.state` を保存して返します。
2. 承認・差戻しでは、HTTP リクエストが `ExpenseAction` の形式か確認し、インスタンス ID で保存済み状態を読み込んで `submitExpense` を呼びます。受理したら状態を保存して返し、拒否されたら `reason` と、入力エラーの場合は `issues` を返します。
3. 承認の受理後、保存済みの `awaiting_effect` 状態を `runPendingApproval` に渡し、成功時の状態を保存します。ハンドラーが失敗した場合は同じ待機状態から再試行できます。外部処理の重複を防ぐキーには、インスタンス ID と `effect.id` の組み合わせを使えます。

`effectSucceeded` の第3引数は `EffectSuccess` です。次の **5項目すべてが必須** です。`userId` は副作用を発生させた提出の履歴から取得します。

| 項目 | 渡す値 |
| --- | --- |
| `type` | 固定値 `"effect_succeeded"` |
| `effectId` | 成功した副作用の `effect.id` |
| `expectedVisitId` | その副作用の `effect.visitId` |
| `commandId` | 成功通知の重複判定用 ID。提出時とは別の ID を発行する |
| `occurredAt` | 通知時刻。UTC・ミリ秒付きの `new Date().toISOString()` 形式 |

`start` の入力型は各ステップの変換前の入力型のユニオンです。オブジェクトのキー順は型から判定できないため、先頭ステップのスキーマとの一致は実行時に検証します。この例では `startExpense` の引数を `RequestInput` に絞っています。

HTTP などで入力型が未確定の場合は、`startFromRuntime` と `transitionFromRuntime` を使えます。後者は `RuntimeCommand` を受け取り、ステップ ID と入力の対応を実行時に検証します。どちらも型付きの関数と同じ検証・認可を行います。

担当者を制限する場合は `step` に `assignee` を指定し、`start` と `transition` の最後の引数に `{ authorize }` を渡します。担当を指定したステップでは、同期の `authorize` が `true` を返したユーザーに操作を許可します。

### リクエストを事前に検証する

- `getStartSchema(definition)` は、先頭ステップの `input` と `commandId`、`userId`、`occurredAt` を検証する Valibot スキーマを返します。入力だけを検証する場合は `.entries.input` を使えます。
- `getTransitionSchema(definition, state)` は、現在のステップの入力、訪問 ID、操作のメタデータ、差戻し可能なステップを検証するスキーマを返します。副作用の実行待ちと完了済みの状態では `undefined` を返します。

`state` には直前の操作で受理された `result.state` を渡します。次のステップに進んだ後や差し戻した後も、その時点で受け付ける操作を検証できます。

```ts
import * as v from "valibot";
import { getStartSchema, getTransitionSchema } from "woflw";

const startCheck = v.safeParse(getStartSchema(definition), { ...metadata, input });
const transitionSchema = getTransitionSchema(definition, state);
const commandCheck = transitionSchema && v.safeParse(transitionSchema, command);
```

入力を変換するスキーマでは `.output` に変換後の値が入ります。`start` と `transition` を呼ぶときは元の入力を渡してください。権限や操作 ID の重複は操作の実行時に判定します。

## 3. フロントエンドで画面を組み立てる

共有定義とサーバーから受け取った `WorkflowState` を `inspect` に渡します。開始前は `initialState(expense)` で初回フォームを表示できます。入力待ちの `current` を `workflowInputs` に渡すと、スキーマと `form` の設定から入力欄を描画できます。

送信時は `v.safeParse(current.input, input)` で入力欄の値を検証し、エラーを `workflowInputs` に渡します。検証に成功したら変換前の値を送信します。訪問 ID が変わるとフォームを作り直すため、差戻し後の訪問にも前の画面の入力やエラーが残りません。

```tsx
// ExpenseForm.tsx
import { useState } from "react";
import * as v from "valibot";
import { initialState, inspect, type WorkflowState } from "woflw";
import { workflowInputs, type InputComponentProps, type InputRegistry } from "woflw/react";
import { expense, type ExpenseAction, type RequestInput } from "./expense.ts";

function AmountInput({ field, value, onChange, onClear, issues }: InputComponentProps) {
  return (
    <label>
      {field.label}
      <input
        type="number"
        value={typeof value === "number" ? value : ""}
        required={field.required}
        aria-invalid={issues.length > 0}
        onChange={(event) => {
          const amount = event.currentTarget.valueAsNumber;
          if (Number.isNaN(amount)) onClear();
          else onChange(amount);
        }}
      />
      {issues.length > 0 && <span role="alert">{issues.map(({ message }) => message).join("、")}</span>}
    </label>
  );
}

const registry = {
  components: { number: AmountInput },
  fallback: ({ field }) => <p role="alert">{field.label} の入力欄が登録されていません。</p>,
} satisfies InputRegistry;

type ExpenseFormProps = {
  state: WorkflowState | null;
  onStart: (input: RequestInput) => void;
  onCommand: (request: ExpenseAction) => void;
};

export function ExpenseForm(props: ExpenseFormProps) {
  const view = inspect(expense, props.state ?? initialState(expense));
  if (view.status === "completed") return <p>完了</p>;
  if (view.status === "awaiting_effect") return <p>処理中</p>;
  return <ExpenseVisitForm key={view.current.visit.id} {...props} view={view} />;
}

function ExpenseVisitForm({ state, onStart, onCommand, view }: ExpenseFormProps & {
  view: Extract<ReturnType<typeof inspect>, { status: "awaiting_input" }>;
}) {
  const { current } = view;
  const [input, setInput] = useState<unknown>({});
  const [issues, setIssues] = useState<readonly v.BaseIssue<unknown>[]>([]);
  const fields = workflowInputs(current, { registry, value: input, onChange: setInput, issues });
  const request = view.latestInputs.find(({ stepId }) => stepId === "request")?.input;
  const amount = request && typeof request === "object" && "amount" in request
    ? request.amount
    : undefined;
  const requestMetadata = () => ({
    commandId: crypto.randomUUID(),
    visitId: current.visit.id,
  });

  return (
    <form noValidate onSubmit={(event) => {
      event.preventDefault();
      const checked = v.safeParse(current.input, input);
      if (!checked.success) {
        setIssues(checked.issues);
        return;
      }
      setIssues([]);
      if (current.stepId === "request" && v.is(expense.steps.request.input, input)) {
        if (state === null) onStart(input);
        else onCommand({ ...requestMetadata(), action: "submit", stepId: "request", input });
      } else if (current.stepId === "approve" && v.is(expense.steps.approve.input, input)) {
        onCommand({ ...requestMetadata(), action: "submit", stepId: "approve", input });
      }
    }}>
      <h2>{current.title}</h2>
      {current.stepId === "approve" && typeof amount === "number" && (
        <p>申請額 {amount} 円</p>
      )}
      {fields.map(({ Component }) => Component())}
      <button type="submit">{current.actionLabel}</button>
      {view.availableActions.returnTo.map(({ stepId, title }) => stepId === "request" && (
        <button key={stepId} type="button" onClick={() => onCommand({
          ...requestMetadata(), action: "return", targetStepId: stepId,
        })}>
          {title}へ差し戻す
        </button>
      ))}
    </form>
  );
}
```

`onStart` は開始 API、`onCommand` はインスタンス ID とともに操作 API を呼び出します。応答や再取得で得た最新の状態を `state` に渡すと、次の画面に切り替わります。処理中は状態を再取得し、`stale_visit` が返った場合は最新の状態を表示し直します。履歴を表示するときは `getHistory(expense, state)` を使います。

一連の実装は [共有定義](demo/shared/schema.ts)、[ハンドラー登録](demo/server/definition.ts)、[Node.js の API](demo/node/api.ts)、[副作用の実行](demo/node/effects.ts)、[React の画面](demo/client/main.tsx) で確認できます。

## React の入力 UI

`woflw/react` の `workflowInputs(step, options)` は、描画用の `key`、フィールド情報 `field`、入力欄を生成する関数 `Component` を項目ごとに返します。
`step` には `definition.steps[stepId]` または `inspect` が返す入力待ちの `current` を使えます。
`map` で `field` を参照しながら、入力欄の前後に区切り線やラッパーを追加できます。
入力欄を描画するには `Component()` を呼び出します。登録された入力コンポーネントが描画されるので、入力値の更新時もコンポーネントの型が維持されます。ステップの入力全体を表す項目では `field.key` が `null` になり、描画用の `key` には文字列が入ります。

```tsx
import { useState } from "react";
import {
  type FormStep,
  getInputFields,
  type InputRegistry,
  workflowInputs,
} from "woflw/react";

const registry = {
  components: {
    string: MyTextInput,
    date: MyDateInput,
    textarea: MyTextarea,
  },
  fallback: MyFallbackInput,
} satisfies InputRegistry;

function StepFields({ step }: { step: FormStep }) {
  const [value, setValue] = useState<unknown>(() =>
    getInputFields(step)[0]?.key === null ? undefined : {},
  );
  return workflowInputs(step, { registry, value, onChange: setValue }).map(
    ({ key, field, Component }, i) => (
      <div key={key} data-input-type={field.type}>
        {i > 0 && <hr />}
        {Component()}
      </div>
    ),
  );
}
```

`v.object` と `v.strictObject` は、`form` の指定がない項目も含めてフィールドごとに描画します。
対応表は、登録済みの `form` の `type`、元のスキーマ型、`v.optional` などを外した内側のスキーマ型の順に参照します。
たとえば `v.pipe(v.string(), v.trim())` には `string` が使われます。該当する登録がなければ `fallback` を使います。
単一値、配列、ユニオン、可変キーのオブジェクトなどは、スキーマと値をまとめて対応するコンポーネントに渡します。
入力値の初期化や履歴の表示には、フィールド情報だけを返す `getInputFields(step)` を使えます。

各コンポーネントは `InputComponentProps` の `field`、`value`、`onChange` を使います。
`onChange` には Valibot の変換前の値を渡します。たとえば `v.date()` のコンポーネントは `Date` を渡します。
`onClear()` はオブジェクトのキーを削除するため、任意項目を省略するときに使えます。
検証と提出は呼び出し側で行います。`workflowInputs` のオプション `issues` に Valibot の検証結果を渡すと、各フィールドに対応するエラーがコンポーネントに届きます。
ワークフローの状態に保存する値は、Valibot の変換後に JSON で表現できる必要があります。

## API の入口

| API | 役割 |
| --- | --- |
| `workflow` / `step` | 業務フローを定義する |
| `withHandlers` | 副作用の実装を関連付ける |
| `initialState` | 最初の訪問を入力待ちで開始する |
| `start` | 初期化と初回入力の検証・受理をまとめて行う |
| `definition.complete` / `definition.return` | 型安全にコマンドを生成する |
| `transition` | コマンドを検証し、状態を遷移させる |
| `startFromRuntime` / `transitionFromRuntime` | 未検証の入力や `RuntimeCommand` を受け付ける |
| `getStartSchema` / `getTransitionSchema` | リクエストを事前検証するスキーマを取得する |
| `executeEffect` / `effectSucceeded` | 副作用を実行し、その成功を状態に反映する |
| `inspect` / `getHistory` | 操作情報・履歴を取得する |
| `workflowInputs` / `getInputFields` | ステップの入力定義から UI を組み立てる（`woflw/react`） |

## Node.js の Web アプリ

Node.js 24 と SQLite で起動します。

```sh
pnpm install
pnpm web
```

[http://127.0.0.1:4173/](http://127.0.0.1:4173/) で、捺印申請と経費精算を開始できます。状態と履歴は `.woflw/web.sqlite` に保存され、サーバーを再起動しても続きから操作できます。ポートは `WOFLW_WEB_PORT`、DB ファイルは `WOFLW_WEB_DB` で変更できます。

| HTTP API | リクエストと処理 |
| --- | --- |
| `POST /api/instances` | `{ workflowName, input }` を送ります。サーバーが `startFromRuntime` で初回入力を受理し、保存した状態と実行 ID `id` を返します。 |
| `POST /api/commands` | `{ instanceId, commandId, expectedVisitId, input }` を送ります。サーバーが保存済みの状態を読み込み、現在の訪問に `transitionFromRuntime` を適用します。 |
| `POST /api/commands` で差戻し | `{ instanceId, commandId, expectedVisitId, type: "return", target, reason }` を送ります。`target` は差戻し先のステップ ID です。 |
| `GET /api/instances/:id` | 現在の状態、初回入力を受理した時点の状態、副作用の実行記録を取得できます。 |

`commandId` は操作ごとの UUID、`expectedVisitId` は画面に表示された訪問の ID です。受理済みの入力や履歴は、保存済み状態から復元するので再送は不要です。サーバーは固定のユーザー `demo@example.com` を操作に付与します。状態を更新する際は SQLite のリビジョンを照合し、同じ訪問に対する同時送信で一方が他方を上書きするのを防ぎます。

副作用は入力受理後に SQLite から処理待ち状態を読み込み、バックグラウンドで実行します。捺印の完了時には最新の申請の提出先、経費の支払時には最新の経費申請の金額を `inputs.latest()` で取得します。デモの副作用は SQLite 内の記録で、成功時の状態更新と一緒に書き込みます。失敗時の試行回数と次の再試行時刻も保存します。外部サービスへの副作用を追加する場合は `effect.id` を使った重複対策を接続先に実装します。

動作中の Node.js 版は `DEMO_RUNTIME=node DEMO_URL=http://127.0.0.1:4173 pnpm demo:smoke` で検証できます。

## Cloudflare Workflows のローカルデモ

```sh
pnpm install
pnpm dev
```

[http://127.0.0.1:5173/](http://127.0.0.1:5173/) で、捺印申請と経費精算を試せます。
React・Worker・Cloudflare Workflows・D1 をローカルで動かし、開始、差戻し、再試行、日時付き履歴を確認できます。
副作用はデモ用の実行記録です。

Worker が初回入力を受理し、固定の開始状態を Workflows に渡します。
Workflows は保存済みイベント・ステップ結果から同じ処理順を再現し、D1 には UI が照会する状態を保存します。
デモは固定のユーザー `demo@example.com` を使い、捺印申請の申請・承認をグループ所属で判定します。受理した操作の実行者は画面の履歴に表示されます。

- [共有する業務定義](demo/shared/schema.ts)
- [サーバー側ハンドラー](demo/server/definition.ts)
- [共通の実行ループ](demo/server/runner.ts)

検証は `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build` で実行できます。
起動中のデモとの接続テストは `pnpm demo:smoke` です。
