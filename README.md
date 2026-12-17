# woflw

Valibot で業務フローを定義し、入力の検証・状態遷移・副作用の実行計画を扱う TypeScript ライブラリです。
コアは I/O を行わず、実行基盤や UI から独立しています。

## ワークフロー定義

一種類の業務の進め方を表す、共有可能な宣言です。
`workflow(({ step }) => …)` で、ステップの順序、入力スキーマ、表示情報、副作用の有無を定義します。
順序は `steps` オブジェクトのプロパティ順で決まります。

例えば捺印申請は「申請 → 承認 → 完了報告」です。
同じ定義を使って、複数の申請を個別に実行できます。

## インスタンスと状態

**インスタンス**は、一件の申請に対応するワークフローの実行です。
その進捗を表す **`WorkflowState`** に、現在の訪問、受理済み入力、履歴、実行待ちの副作用を保持します。
全体の状態は `running` または `completed` です。

状態は JSON として保存・復元できます。インスタンス ID と永続化は実行基盤側で管理します。

## ステップと訪問

**ステップ**は「申請」「承認」などの業務上の段階です。
**訪問**は、そのステップを一度実行する単位です。
差戻しによって同じステップを再び実行すると、新しい訪問 ID を発行します。

```text
申請 visit:1 → 承認 visit:2 → 差戻し → 申請 visit:3 → 承認 visit:4
```

過去の訪問や入力は残ります。訪問の状態は次の4種類です。

| 状態 | 意味 |
| --- | --- |
| `awaiting_input` | 入力待ち |
| `awaiting_effect` | 入力受理済み・副作用待ち |
| `completed` | 業務ステップ完了 |
| `returned` | この訪問から過去のステップへ差戻し済み |

## 入力とコマンド

**入力スキーマ**は、各ステップで受け付けるデータを Valibot で表したものです。
型をスキーマから推論し、実行時にも未知の入力を検証します。
スキーマに変換処理がある場合は、変換後の値を保存・利用します。

**コマンド**は、状態に対する操作の要求です。
`complete` は現在のステップに入力を提出し、`return` は現在より前のステップへ差し戻します。

`definition.complete(...)` の戻り値には、ステップ ID と対応する入力型が保持されます。
複数種類のコマンドを扱う場合は `Command<typeof definition>` を使い、`type`・`stepId` で入力型を絞り込めます。
入力は変換前のスキーマ型、ハンドラーは変換後のスキーマ型です。

外部から届くコマンドの型は `RuntimeCommand` で、未検証の `input` は `unknown` です。
`transition`・`start`・`effectSucceeded` の入口も `unknown` を受け付け、実行時に検証します。
検証・保存後の汎用データは `Json` で表します。

各操作コマンドには、重複検出用の `commandId`、対象訪問を確認する `expectedVisitId`、操作日時の `occurredAt`、操作したユーザーの `userId` を持たせます。
日時は外部で確定した UTC 文字列です。受理済み ID の再送や、古い訪問への操作は拒否します。

**`transition`** は、定義・状態・コマンドから、新しい状態と副作用の計画を返す純粋関数です。
拒否した場合は状態を変更しません。時刻や乱数を内部で生成しません。

## 実行者と担当

`start`、`complete`、`return` に渡す `userId` は空でない文字列です。利用側が認証済みのユーザーから取得します。
履歴のすべての項目に `userId` が保存され、`getHistory` から取得できます。自動処理の `effect_succeeded` は、その処理を起こした操作の `userId` を引き継ぎます。

ステップには `assignee: string` を指定できます。ライブラリは両方の文字列をそのまま扱い、意味づけと権限判定を `start` と `transition` の最後の引数に渡す `authorize` に委ねます。例えば、`userId` をメールアドレス、`assignee` をグループ ID として使えます。

```ts
const definition = workflow(({ step }) => ({
  name: "request",
  steps: {
    apply: step(v.object({}), { assignee: "requesters" }),
    approve: step(v.object({}), { assignee: "approvers" }),
  },
}));

const groupsByUser = new Map([
  ["alice@example.com", new Set(["requesters"])],
  ["bob@example.com", new Set(["approvers"])],
]);
const options: TransitionOptions = {
  authorize: ({ userId, assignee }) =>
    groupsByUser.get(userId)?.has(assignee) === true,
};

const result = start(
  definition,
  {},
  { commandId, occurredAt, userId: authenticatedUser.email },
  options,
);
// 後続の操作も同じ形式で判定します。
// transition(definition, savedState, command, options);
```

担当を指定したステップでは、`authorize` が `true` を返した場合に進めます。未指定の判定や拒否は `forbidden` になります。担当を省略したステップでは判定を呼びません。
差戻しでは操作元のステップに対して判定し、差戻し先では次の操作時にそのステップの担当を判定します。`inspect` の `availableActions` は状態上の操作可否を表します。

`authorize` は同期関数です。外部サービスや DB から所属情報を取得する場合は、遷移を呼ぶ前に取得し、その結果を判定関数で参照します。遷移を再生する実行基盤では、判定に使った情報または確定した遷移結果を保存します。

## 副作用とハンドラー

**副作用**は、書類の保存や外部サービスの呼び出しなど、I/O を伴う処理です。
`effect: true` で必要性を宣言し、`withHandlers<Context>(handlers)` でサーバー側の実装を関連付けます。
**Context** は、その実装に渡すサービスや依存関係です。

**`Effect`** は、副作用を実行するためのデータです。対象ステップ、訪問 ID、ハンドラー、受理済み入力を持ちます。
エンジンは計画を生成し、外部ランタイムが実行します。

入力の受理と業務ステップの完了は別です。
副作用がある場合は `awaiting_effect` で停止し、`effectSucceeded` による成功通知を受けて次へ進みます。
副作用がなければ、入力受理と同時に進みます。
失敗した副作用は同じ計画で再試行でき、入力の再提出は不要です。
外部処理の重複実行への対策は、実行基盤や接続先で行います。

ハンドラーには `input`・`context` に加えて `inputs` が渡されます。
`withHandlers` ではステップ ID と変換後の入力型を定義から推論します。

```ts
completion: async ({ input, inputs, context }) => {
  const request = inputs.latest("request"); // 申請の入力型 | undefined
  if (!request) throw new Error("申請入力がありません");
  await context.saveDocument(input.scannedDocumentKey, request.destination);
}
```

`inputs.latest(stepId)` は最新の過去入力、`inputs.all(stepId)` は古い順の `{ visitId, input }` 配列です。
実行中の訪問より前の完了済み訪問を対象とし、差戻し前の入力や同じステップの過去入力も含みます。
未完了の現在の入力は `input` から参照し、過去入力がない場合は `undefined` / 空配列を返します。
取得値はコピーされるため、変更しても保存済み状態には影響しません。
`step(schema, handler)` に直接書くハンドラーでは、過去入力は汎用の `Json` 型になります。

外部ランタイムは `executeEffect(definition, pendingState, context)` に実行待ち状態を渡します。
同じ保存済み状態から再試行すると、同じ過去入力を参照できます。

定義とハンドラーの例：[examples/seal-request.ts](examples/seal-request.ts)

## 操作情報と履歴

**`inspect`** は、状態から現在のステップ、入力項目、提出の可否、差戻し先、実行待ちの副作用を導出します。
UI はこれを参照して画面を組み立てます。

**`getHistory`** は、保存済み履歴に表示名や訪問の参照を加え、日時・入力・差戻しの経緯を取得します。
履歴の種類は `complete`、`return`、`effect_succeeded` です。

状態や取得結果は判別共用体です。`status` や `type` で分岐すると、その種類に対応するデータの型が確定します。
例えば `complete` の履歴には入力が必ずあり、`return` の履歴には差戻し先が必ずあります。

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
| `POST /api/instances` | `{ workflowName, input }` を送ります。サーバーが `start` で初回入力を受理し、保存した状態と実行 ID `id` を返します。 |
| `POST /api/commands` | `{ instanceId, commandId, expectedVisitId, input }` を送ります。サーバーが保存済みの状態を読み込み、現在の訪問に `transition` を適用します。 |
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
