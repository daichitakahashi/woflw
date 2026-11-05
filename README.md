# woflw

Valibot ベースのワークフロー DSL と、I/O を行わない状態遷移エンジンです。
コアライブラリは Cloudflare、DB、HTTP、UI に依存しません。
`demo/` には React・Worker・Cloudflare Workflows・ローカル D1 を接続した動作確認用アプリがあります。

## 開発

Node.js 22.18 以降（TypeScript の実行に対応するバージョン）と pnpm 10 を使用します。
このパッケージは TypeScript ソースを公開する ESM です。アプリケーション側で直接実行またはバンドルしてください。

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm lint
```

`pnpm test` は Vitest による単体テスト、`pnpm typecheck` は DSL の型テストも実行します。
`pnpm test:watch` で変更を監視しながらテストを実行できます。
テストはソースと同じ `src/` に配置しています（`workflow.test.ts`、`workflow.types.ts`）。

## UI から試す（ローカル）

```sh
pnpm install
pnpm dev
```

[http://127.0.0.1:5173/](http://127.0.0.1:5173/) を開いてください。
`pnpm dev` はローカル D1 のマイグレーションを適用してから、React UI・Worker・Workflows を起動します。
Cloudflare アカウントやリモートへのデプロイは不要です。

1. 「サンプルデータを入力」を押すか、申請書類のキーと提出先を入力します。
2. 必要なら「初回の副作用を一度だけ失敗させる」を選び、「ワークフローを開始」を押します。
3. Worker が入力を検証・受理し、`{ initialState, failFirstEffect }` を `WORKFLOW.create()` の `params` に渡します。
4. Workflows が初回の副作用を実際の `step.do()` で実行し、承認入力を `step.waitForEvent()` で待ちます。失敗デモは 2 秒後に自動再試行されます。
5. 承認し、完了報告で捺印済み書類のキーを入力してください。承認・完了報告から過去のステップへの差戻しもできます。

右側の「操作履歴」で、各訪問の入力・日時・差戻し元・先・理由を確認できます。
「副作用」では実行済みの処理、「実行データ」では D1 の現在状態と固定の開始ペイロードを確認できます。
デモの副作用は D1 への実行記録です。書類のアップロードや外部サービスへの保存は行いません。
初回の申請と最後の完了報告に副作用があり、再申請では別の訪問・副作用 ID が生成されます。

データは Git 管理外の `.wrangler/state/` に保存されます。
ブラウザーの再読み込みや開発サーバーの再起動後も、左の申請一覧から再開できます。
選択した申請は URL の `instance` パラメーターにも残ります。

```sh
pnpm demo:smoke  # 起動中のサーバーで初回検証・再試行・差戻し・再申請・完了を確認
pnpm build       # UI と Worker のビルド（デプロイは行わない）
pnpm demo:types  # Wrangler 設定変更後に Worker の型を再生成
```

動作確認はローカル環境にサンプル申請を 1 件作成します。
認証・認可を省略したローカル確認用アプリです。開発サーバーは `127.0.0.1` にバインドします。

| ファイル | 役割 |
| --- | --- |
| `demo/client/main.tsx` | React の入力フォーム、操作履歴、副作用・ペイロード表示 |
| `demo/shared/schema.ts` | ブラウザーと Worker が共有する Valibot スキーマ |
| `demo/server/definition.ts` | デモ用 DSL とサーバー側ハンドラー |
| `demo/server/worker.ts` | 初回入力受理、インスタンス作成、入力イベント送信、状態取得 API |
| `demo/server/workflow.ts` | Cloudflare Workflows と D1 を接続するアダプター |
| `demo/server/runner.ts` | 固定ペイロードとイベントからの実行・リプレイ |
| `demo/server/runner.test.ts` | 差戻しを含む呼び出し列の一致、中断・再試行のテスト |

## DSL

`workflow<Context>()` に一度だけコンテキスト型を指定し、`step(schema, onComplete?)` でステップを定義します。
コンテキストが不要なら `workflow()` で構いません。

```ts
import * as v from "valibot";
import { workflow } from "./src/workflow.ts";

type Context = {
  saveDocument: (key: string) => Promise<void>;
};

export const sealRequest = workflow<Context>()(({ step }) => ({
  name: "seal-request",
  steps: {
    request: step(v.object({
      documentKey: v.string(),
      destination: v.string(),
    })),
    approval: step(v.object({})),
    completion: step(
      v.object({ scannedDocumentKey: v.string() }),
      async ({ input, context }) => {
        // input は { scannedDocumentKey: string } と推論される。
        await context.saveDocument(input.scannedDocumentKey);
      },
    ),
  },
}));
```

実行可能な同じ定義は [examples/seal-request.ts](examples/seal-request.ts) にあります。
`definition.order` に `Object.keys(steps)` の順序を確定して保持します。
数値形式のキーは JavaScript の規則に従い昇順になるため、通常は業務名のキーを使用してください。

ハンドラーの `input` は `v.InferOutput`、型安全なコマンド生成の `input` は `v.InferInput` に対応します。
入力を変換するスキーマでも、変換済みの値が履歴・副作用へ渡り、ハンドラー実行時に再変換されません。
同期スキーマのみ使用できます。スキーマ内の検証・変換処理も純粋かつ決定的に記述してください。

## 公開 API の使い方

```ts
import {
  initialState, transition, effectSucceeded, executeEffect,
} from "./src/workflow.ts";
import { sealRequest } from "./examples/seal-request.ts";

let state = initialState(sealRequest);
// 最初の request 訪問が入力待ち。初期化直後に初回入力を提出できる。
const submitted = transition(sealRequest, state, sealRequest.complete(
  "request",
  { documentKey: "original.pdf", destination: "取引先" },
  { commandId: "submit-1", expectedVisitId: "visit:1", occurredAt: "2026-11-03T08:00:00.000Z" },
));
if (submitted.type === "accepted") state = submitted.state;

const approved = transition(sealRequest, state, sealRequest.complete(
  "approval", {}, { commandId: "approve-1", expectedVisitId: "visit:2", occurredAt: "2026-11-03T09:00:00.000Z" },
));
if (approved.type === "accepted") state = approved.state;

const accepted = transition(sealRequest, state, sealRequest.complete(
  "completion", { scannedDocumentKey: "scan.pdf" },
  { commandId: "finish-1", expectedVisitId: "visit:3", occurredAt: "2026-11-03T10:00:00.000Z" },
));

if (accepted.type === "accepted") {
  state = accepted.state; // ここで入力受理済みの状態を永続化する。
  const effect = accepted.effects[0];
  if (effect) {
    // この部分だけが I/O を行う外部ランタイム。保存処理は利用側が実装する。
    await executeEffect(sealRequest, effect, {
      async saveDocument(key) { console.log("保存:", key); },
    });
    const finished = effectSucceeded(sealRequest, state, {
      type: "effect_succeeded",
      commandId: "effect-success-1",
      expectedVisitId: effect.visitId,
      effectId: effect.id,
      occurredAt: "2026-11-03T10:01:00.000Z",
    });
    if (finished.type === "accepted") state = finished.state;
    // state.status === "completed"、state.currentVisitId === null
  }
}
```

- `initialState(definition)`：最初の訪問を生成します。
- `definition.complete(stepId, input, metadata)`：ステップ ID と入力の対応を型検査してコマンドを生成します。検証・状態遷移は行いません。
- `transition(definition, state, unknownCommand)`：業務コマンドの形と入力を実行時に検証します。
- `effectSucceeded(definition, state, unknownNotification)`：副作用成功を反映する、ランタイム専用の純粋関数です。
- `executeEffect(definition, effect, context)`：信頼できる実行計画をハンドラーへ渡す、任意の I/O ヘルパーです。状態更新や成功通知は行いません。
- `StepId<typeof sealRequest>`：`"request" | "approval" | "completion"` になります。

実行時境界は `unknown` を受け取るため、JSON で受け取ったコマンドにも使用できます。
外部の副作用成功通知は、ランタイム側で信頼できる経路に限定してください。
状態と実行計画は、この定義から生成されて改変されていないことを前提とします。
任意の外部 JSON を状態として検証する機能は含みません。

### 差戻し

例えば `completion` が入力待ちのとき、以下で `request` の新しい訪問を開始できます。

```ts
const returned = transition(sealRequest, state, {
  type: "return",
  commandId: "return-1",
  expectedVisitId: "visit:3",
  occurredAt: "2026-11-03T09:30:00.000Z",
  target: "request",
  reason: "宛先を修正してください",
});
```

遷移先は定義順で現在より前のステップに限ります。現在と同じステップへの直接差戻しはできません。
元の訪問は `returned` となり、完了済み訪問・入力・履歴を残して新しい訪問に移ります。
再申請・再承認も新しい訪問として記録されます。

### 日時と履歴の表示

`complete`、`return`、副作用成功通知には `occurredAt` が必須です。
外部ランタイムで確定した操作日時を、UTC の `YYYY-MM-DDTHH:mm:ss.sssZ` 形式で渡してください。
存在しない日付や形式不正・日時の欠落は `invalid_command` で拒否します。
エンジンは渡された日時を履歴へそのまま記録し、現在時刻の取得や補完は行いません。
初期化のみでは履歴は追加されません。

副作用がある場合は、`complete` の入力受理日時と `effect_succeeded` の業務完了日時を別々に保持します。
副作用がない場合は `complete` の日時が業務完了日時でもあります。
履歴の表示順は配列の順序を使ってください。日時の単調増加は要求しません。

差戻し履歴は、以下のように日時・差戻し元・先・理由を表示できます。

```ts
const visits = new Map(state.visits.map((visit) => [visit.id, visit]));
const returnHistory = state.history
  .filter((entry) => entry.type === "return")
  .map((entry) => ({
    occurredAt: entry.occurredAt,
    from: visits.get(entry.expectedVisitId)?.stepId,
    to: entry.nextVisitId === null ? undefined : visits.get(entry.nextVisitId)?.stepId,
    reason: entry.reason,
  }));
```

入力履歴は `complete` イベントの `expectedVisitId` に対応する訪問の `input` を参照します。
再申請後も元の入力と日時が残り、JSON で保存・復元した後も同じ経緯を表示できます。
再送・リプレイでは、保存済みコマンドの日時を再利用してください。
同じコマンド ID に新しい日時を付けても履歴は更新されません。
日時なしで保存された既存の状態の履歴へ、自動的に日時を補う機能はありません。

## 状態と遷移の契約

`WorkflowState` は以下の JSON データだけを保持します。

| フィールド | 内容 |
| --- | --- |
| `workflowName` | 定義名 |
| `status` | `running` または `completed` |
| `currentVisitId` | 現在の訪問 ID。全体完了時は `null` |
| `visits` | 訪問順の配列。各訪問のステップ ID・状態・検証済み入力・副作用計画 |
| `history` | 受理したコマンドの ID・対象訪問・種類・遷移後の訪問 ID・差戻し理由・日時 (`occurredAt`) |

ステップ ID は業務ステップ、訪問 ID はそのステップの各実行を識別します。
現在のステップは `visits` の末尾から参照できます。
ID はインスタンス内の連番 `visit:1`、`visit:2` … として決定的に生成します。
副作用 ID は `${visitId}:onComplete` です。インスタンスをまたぐ識別には利用側のインスタンス ID を付けてください。
時刻・乱数・外部 ID 発行をエンジン内で使用しません。

| 操作 | 訪問の変化 | 次のステップ |
| --- | --- | --- |
| ハンドラーなしの `complete` | `awaiting_input` → `completed` | 直ちに進む。最終なら全体完了 |
| ハンドラーありの `complete` | `awaiting_input` → `awaiting_effect` | 進まず、実行計画を返す |
| `effectSucceeded` | `awaiting_effect` → `completed` | 進む。最終なら全体完了 |
| `return` | `awaiting_input` → `returned` | 過去ステップの新しい訪問を開始 |

副作用待ちでは `complete` / `return` を `effect_pending` で拒否します。
副作用の失敗は状態遷移として記録しません。同じ計画を再実行し、成功したときだけ通知します。
再起動後も `state.visits.at(-1)?.effect` から計画を取得できます。
その訪問の状態が `awaiting_effect` であることを確認してから実行してください。
実行試行ごとのログは外部ランタイム側で管理します。

受理したコマンド ID は `history` で重複検出します。業務・ランタイムの両チャネルで同じ名前空間です。
同一 ID は、内容を変更して再送しても `duplicate_command` で拒否し、状態を変更しません。
受理済みコマンドの結果を再返却する機能はありません。拒否した ID は消費しません。
`expectedVisitId` が現在の訪問と異なるコマンドは `stale_visit` で拒否します。
同じ成功通知も新しい ID での遅延通知も、二重に進行させません。
これらの保証は、最新状態に対してコマンドを直列に適用する場合に成立します。

拒否結果は `{ type: "rejected", state, reason, issues? }` で、`state` は元と同じ参照です。
受理結果は `{ type: "accepted", state, effects }` です。
状態は不変データとして扱ってください。入力は保存前にコピーし、ハンドラーにも別のコピーを渡します。

Valibot の出力が JSON に忠実に保存できない場合は `non_json_input` で拒否します。
`undefined`、`Date`、`bigint`、非有限数、`-0`、循環参照などは、スキーマ側で文字列・`null` などへ変換してください。
入力不正なら `invalid_input` とメッセージ一覧を返します。

```ts
const json = JSON.stringify(state);
// 信頼できる保存先から、同じ定義に対応する状態を復元する。
const restored = JSON.parse(json);
```

## Cloudflare Workflows アダプターの構造

`demo/server/` のローカルアダプターは、次の境界でコアを利用しています。

1. Worker が `initialState()` と初回の `transition()` を実行します。受理済み状態を D1 に保存し、その状態を固定の開始ペイロードとして Workflows に渡します。
2. Workflows は常に開始ペイロードから経路を組み立てます。副作用は effect ID を名前にした `step.do()` 内で実行し、成功日時もその戻り値として保存します。
3. 副作用成功通知を適用した状態は別の `step.do()` で D1 に反映し、JSON 化した状態を戻り値として保持します。状態は戻り値から更新するため、コールバックがキャッシュで省略されても復元できます。
4. 入力待ちは決定的な連番・訪問 ID による名前の `step.waitForEvent()` です。Worker は入力コマンドに日時を付けてイベントを送信し、Workflows 側で改めて現在状態に対して遷移を判定します。
5. 拒否されたコマンドも別のイベント待機枠を消費して結果を記録するため、リプレイで待機名が衝突しません。

D1 は UI が照会する最新状態と履歴の保存先です。リプレイの冒頭で D1 の最新状態を読み、過去の呼び出しを飛ばすことはしません。
表示用状態の更新は履歴件数を比較し、古い更新で巻き戻らないようにします。
副作用の実行記録にはインスタンス ID と effect ID の一意制約を使い、同じ処理を重複記録しません。

`runner.test.ts` は成功済みステップのコールバックを呼ばないキャッシュを再現し、差戻し後も同じ呼び出し列・入力・日時になることを検証します。
実際の Workflows エミュレーターとの接続は `pnpm demo:smoke` で確認できます。

外部サービスの呼び出し成功と結果保存の間に中断する可能性があるため、将来外部サービスへ接続する場合もインスタンス ID と effect ID による冪等化が必要です。
エンジンは外部サービスに対する exactly-once 実行を保証しません。
