# woflw

Valibot ベースのワークフロー DSL と純粋な状態遷移エンジンです。
業務定義を UI とサーバーで共有し、副作用の実装をサーバー側で関連付けます。
コアは Cloudflare、DB、HTTP、React に依存しません。

## ローカル UI を試す

Node.js 22.18 以降と pnpm 10 を使用します。

```sh
pnpm install
pnpm dev
```

[http://127.0.0.1:5173/](http://127.0.0.1:5173/) を開きます。
ローカル D1 のマイグレーション後、React・Worker・Cloudflare Workflows が起動します。
Cloudflare アカウントやリモートへのデプロイは不要です。

- 捺印申請：申請 → 承認 → 完了報告の3段階。
- 経費精算：経費申請 → 経費承認 → 支払記録 → 受領確認の4段階。

「サンプルデータを入力」から開始し、画面に従って入力を提出してください。
差戻し先は現在の操作情報から表示され、再申請フォームには過去の入力が入ります。
操作履歴・副作用の記録・現在状態・開始ペイロードを確認できます。
「初回の副作用を一度だけ失敗させる」を選ぶと、2 秒後の自動再試行を確認できます。

副作用は D1 へのデモ用実行記録です。外部への支払・ファイル保存は行いません。
データは Git 管理外の `.wrangler/state/` に残り、ブラウザーやサーバーの再起動後も一覧から再開できます。
URL の `workflow` と `instance` パラメーターで表示対象を保持します。
認証・認可を省略したローカル確認用アプリで、サーバーは `127.0.0.1` にバインドします。

## DSL：共有宣言とサーバー側ハンドラー

```ts
// 共有モジュール
import * as v from "valibot";
import { workflow } from "./src/workflow.ts";

export const seal = workflow(({ step }) => ({
  name: "seal-request",
  title: "捺印申請",
  steps: {
    request: step(v.object({ documentKey: v.string() }), {
      title: "申請",
      actionLabel: "申請する",
      form: { documentKey: { label: "申請書類のキー" } },
    }),
    approval: step(v.object({}), {
      title: "承認", actionLabel: "承認する",
    }),
    completion: step(v.object({ scannedDocumentKey: v.string() }), {
      title: "完了報告",
      effect: true,
      form: { scannedDocumentKey: { label: "捺印済み書類のキー" } },
    }),
  },
}));

// サーバー側モジュール
const executable = seal.withHandlers<{
  saveDocument: (key: string) => Promise<void>;
}>({
  completion: async ({ input, context }) => {
    // input は { scannedDocumentKey: string } と推論される。
    await context.saveDocument(input.scannedDocumentKey);
  },
});
```

[examples/seal-request.ts](examples/seal-request.ts) に実行可能な例があります。
`effect: true` のステップには全てハンドラーを指定し、それ以外には指定しません。
対応を型と実行時の両方で検証し、宣言を変更せずに新しい実行用定義を返します。
共有宣言でも入力検証・遷移計画は可能ですが、副作用の実行にはハンドラーが必要です。
`workflow(({ step }) => ...)` で宣言し、Context 型は `withHandlers<Context>(handlers)` 側で指定します。
外側で Context の型引数を指定する必要がなく、ステップはコールバックの戻り値から推論されます。

`definition.order` は `Object.keys(steps)` の順序です。数値形式のキーは JavaScript の規則で昇順になります。
`title`・`description`・`actionLabel` は表示情報です。表示名未指定時には ID、操作ラベル未指定時には「提出する」を使います。
`form` は入力スキーマに存在するキーだけを型安全に指定できます。
項目は `label`、`type`（`text` / `number` / `textarea`）、`placeholder`、`description`、`example`、`required` を持ちます。
検証ルールは Valibot に記述し、表示情報は検証・遷移ルールを変更しません。

共通 UI はフラットな文字列・数値のフォームを扱い、任意項目の空欄は送信から省きます。
複雑なスキーマには利用側で対応するフォームを実装できます。コアは任意の同期 Valibot スキーマを扱えます。
ハンドラーの入力は `v.InferOutput`、コマンド生成の入力は `v.InferInput` です。
変換後の値を履歴と副作用に使い、実行時に再変換しません。検証・変換も純粋かつ決定的に記述してください。

## 開始・入力提出・差戻し

```ts
import { start, transition } from "./src/workflow.ts";

// Worker 側で初回入力を検証・受理。スキーマ変換前の入力を渡す。
const result = start(executable, { documentKey: "original.pdf" }, {
  commandId: "start-1", occurredAt: "2026-11-05T00:00:00.000Z",
});
if (result.type === "rejected") throw new Error(result.reason);
let state = result.state;
// この状態を WORKFLOW.create({ id, params: { initialState: state } }) に渡せる。

const command = executable.complete("approval", {}, {
  commandId: "approve-1", expectedVisitId: "visit:2",
  occurredAt: "2026-11-05T01:00:00.000Z",
});
const approved = transition(executable, state, command);
if (approved.type === "accepted") state = approved.state;

const returned = transition(executable, state, executable.return("request", {
  commandId: "return-1", expectedVisitId: "visit:3",
  occurredAt: "2026-11-05T02:00:00.000Z",
}, "書類を修正してください"));
```

- `initialState(definition)`：最初の訪問を入力待ちで生成。
- `start(definition, unknownInput, { commandId, occurredAt })`：初期化と初回入力受理をまとめた純粋関数。最初のステップと訪問 ID を自動指定。
- `definition.complete(stepId, input, metadata)`：ステップとスキーマ入力の対応を型検査し、コマンドを生成。
- `definition.return(target, metadata, reason?)`：存在するステップを型検査し、差戻しコマンドを生成。
- `transition(definition, state, unknownCommand)`：コマンドと入力を実行時に検証し、状態と実行計画を返す。
- `StepId<typeof seal>`：定義したステップ ID の共用体。

`start` と `transition` は外部入力を受けるため `unknown` を検証します。
存在するステップであっても、現在以降への差戻しは遷移時に拒否します。
拒否結果は `{ type: "rejected", state, reason, issues? }` で、状態は元と同じ参照です。
受理結果は `{ type: "accepted", state, effects }` です。

## 操作情報と履歴の取得

```ts
import { inspect, getHistory } from "./src/workflow.ts";

const view = inspect(seal, state);
switch (view.status) {
  case "awaiting_input":
    view.current.form; // 現在の訪問・スキーマ・入力項目は必ず存在する
    view.availableActions.complete; // true
    view.availableActions.returnTo; // 差戻し可能なステップ一覧
    break;
  case "awaiting_effect":
    view.pendingEffects[0]; // Effect。undefined にはならない
    view.current.visit.input; // 受理済み入力
    break;
  case "completed":
    view.current; // null
    break;
}
view.latestInputs; // 各ステップで最後に受理した入力と訪問 ID

const history = getHistory(seal, state);
for (const event of history) {
  if (event.type === "complete") {
    event.input; // 必須の Json。その訪問で受理した変換済みの入力
  } else if (event.type === "return") {
    event.to.stepId; // 差戻し先は必ず存在する
    event.reason; // 任意の差戻し理由
  } else {
    event.to; // 副作用成功後の遷移先。最終なら null
  }
}
```

どちらも状態を変更せず、入力・訪問・履歴から情報を導出します。
`inspect` には Valibot スキーマが含まれるため、永続化対象は引き続き `WorkflowState` です。
共有宣言とサーバー側定義のどちらでも、同じ状態から同じ情報を取得できます。
UI は操作情報を参照しますが、実際の受理時にも `transition` が検証するため古い画面からの操作は拒否できます。

## 状態・日時・重複処理

`WorkflowState` は JSON データだけを持ち、`status` で判別する共用体です。
実行中の `currentVisitId` は文字列、全体完了後は `null` として型で対応付けています。
訪問も `status` による共用体で、副作用待ちには入力と実行計画、完了には入力が必須です。
入力待ち・差戻し済みの訪問へ入力や副作用を持たせることはできません。

| フィールド | 内容 |
| --- | --- |
| `workflowName` | 定義名 |
| `status` | `running` または `completed` |
| `currentVisitId` | 現在の訪問 ID。全体完了時は `null` |
| `visits` | 訪問順の配列。ステップ ID、状態、検証済み入力、副作用計画 |
| `history` | 受理したコマンド ID、対象訪問、種類、遷移後の訪問 ID、理由、日時 |

訪問 ID はインスタンス内の `visit:1`、`visit:2` …、副作用 ID は `${visitId}:onComplete` です。
外部でインスタンスをまたいで識別する際はインスタンス ID を付けてください。
差戻しは現在より前のステップに限り、新しい訪問を開始します。過去の入力や完了履歴は削除しません。

全てのコマンドと副作用成功通知に `occurredAt` が必須です。
外部ランタイムで確定した UTC 日時を `YYYY-MM-DDTHH:mm:ss.sssZ` 形式で渡します。
存在しない日付・形式不正・日時の欠落は `invalid_command` で拒否します。
エンジン内で現在時刻・乱数を生成せず、再送・リプレイでは元の日時を再利用します。
日時の単調増加は要求しません。表示順は履歴配列の順序を使ってください。
初期化のみでは履歴は追加されず、日時なしで保存された履歴へ日時を補完する機能もありません。

受理したコマンド ID は履歴で重複検出します。業務操作とランタイム通知で共通の名前空間です。
同じ ID は内容や日時を変更しても `duplicate_command` で拒否し、状態を変更しません。
受理済み結果を再返却する機能はなく、拒否した ID は消費しません。
現在の訪問 ID と違う `expectedVisitId` は `stale_visit` で拒否します。
この保証は最新状態にコマンドを直列適用する場合に成立します。

入力は保存前にコピーし、ハンドラーにも別のコピーを渡します。状態は不変データとして扱ってください。
スキーマ出力が JSON で忠実に保存できなければ `non_json_input` で拒否します。
`undefined`、`Date`、`bigint`、非有限数、`-0`、循環参照などはスキーマで文字列や `null` に変換してください。
入力不正は `invalid_input` と必須のメッセージ一覧を返します。他の拒否理由は `issues` を持ちません。

```ts
const json = JSON.stringify(state);
const restored = JSON.parse(json);
```

復元する状態は、信頼できる保存先から読み、同じ定義で扱うことを前提とします。
任意の外部 JSON を状態として検証する API や、定義のバージョン管理は含みません。

## 副作用のライフサイクル

| 操作 | 訪問の変化 | 次のステップ |
| --- | --- | --- |
| 副作用なしの `complete` | `awaiting_input` → `completed` | 直ちに進む。最終なら全体完了 |
| 副作用ありの `complete` | `awaiting_input` → `awaiting_effect` | 進まず、実行計画を返す |
| `effectSucceeded` | `awaiting_effect` → `completed` | 進む。最終なら全体完了 |
| `return` | `awaiting_input` → `returned` | 過去ステップの新しい訪問を開始 |

`executeEffect(definition, effect, context)` は計画をハンドラーに渡す任意の I/O ヘルパーです。
状態更新や成功通知は行いません。信頼できる計画を渡してください。
`effectSucceeded(definition, state, unknownNotification)` は成功を反映するランタイム専用の純粋関数です。
通知は `{ type: "effect_succeeded", commandId, expectedVisitId, occurredAt, effectId }` です。
業務コマンドを扱う `transition` と通知チャネルを区別しています。

副作用待ちでは入力提出・差戻しを `effect_pending` で拒否します。
失敗は状態遷移として記録せず、入力を再提出せずに同じ計画を再試行できます。
`complete` の入力受理日時と `effect_succeeded` の業務完了日時を別々に保持します。
重複・遅延した成功通知で二重に進みません。

## 共通 UI・Workflows アダプター

| ファイル | 役割 |
| --- | --- |
| `src/definition.ts` | DSL、表示情報、型安全なコマンド生成、ハンドラーの関連付け |
| `src/workflow.ts` | 開始、入力検証、純粋な状態遷移、副作用成功通知 |
| `src/inspect.ts` | 操作情報、入力・差戻しの履歴取得 |
| `demo/shared/schema.ts` | 捺印申請と経費精算の共有宣言・登録 |
| `demo/server/definition.ts` | 宣言へのサーバー側ハンドラーの関連付け・登録 |
| `demo/client/main.tsx` | 定義と inspect / getHistory を使う共通 React UI |
| `demo/server/worker.ts` | 開始、インスタンス作成、入力イベント送信、照会 API |
| `demo/server/runner.ts` | 定義を引数に取る共通の実行・リプレイ |
| `demo/server/workflow.ts` | Cloudflare Workflows・D1 接続 |

新しい業務を追加するときは共有宣言とハンドラーを登録します。
UI や実行ループに、業務名・ステップ ID に応じた分岐を追加する必要はありません。
実行基盤側のクラス名 `SealRequestWorkflow` は既存のローカル設定との互換性のため残していますが、実行処理は定義を引数に取ります。

Worker は選択された定義の `start` で初回入力を受理し、その状態を固定の開始ペイロードにします。
Workflows はペイロードと保存済みイベントから同じ経路を組み立てます。
副作用は effect ID の `step.do()` で実行し、成功日時も戻り値として保存します。
状態は別の `step.do()` で D1 に反映し、保存済みの戻り値から変数を更新します。
コールバックがキャッシュで省略されても、同じ状態が復元されます。
入力待ちは連番と訪問 ID による決定的な名前の `step.waitForEvent()` です。
拒否されたコマンドも別のイベント待機枠を消費するため、待機名は衝突しません。

D1 は UI が照会する状態と履歴の保存先です。
リプレイの冒頭で D1 の最新状態を読み、過去の呼び出しを飛ばすことはしません。
表示用状態は履歴件数を比較して更新し、古い書き込みで巻き戻らないようにします。
実行記録はインスタンス ID と副作用 ID の一意制約で重複を防ぎます。
外部サービスに接続する際も同じキーで冪等化してください。外部サービスに対する exactly-once 実行は保証しません。

## 検証

```sh
pnpm test        # エンジン・問い合わせ・ハンドラー関連付け・両業務のリプレイ
pnpm typecheck   # DSL の型テスト、コア、UI、Worker
pnpm lint
pnpm build       # UI と Worker のビルド。デプロイはしない
pnpm demo:smoke  # 起動中のローカル環境で両業務の再試行・差戻し・再申請・完了・D1 復元
pnpm demo:types  # Wrangler 設定変更後に型を再生成
```

テストはソースと同じディレクトリに配置しています。
`pnpm test:watch` で変更を監視できます。
接続テストは各ワークフローのサンプル申請を1件ずつローカルに作成します。
`runner.test.ts` は成功済みコールバックを呼ばないキャッシュを再現し、リプレイ時の呼び出し列と入力・日時の一致を検証します。
