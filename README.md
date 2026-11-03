# woflw

Valibot ベースのワークフロー DSL と、I/O を行わない状態遷移エンジンです。
Cloudflare、DB、HTTP、UI には依存しません。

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

## 将来の Cloudflare Workflows 接続

接続部分は外部アダプターとして追加できます。今回の実装には含みません。

1. インスタンス ID と状態を対応付け、最新状態を取得して `transition` を呼びます。
2. 受理済み状態と副作用計画を保存してから実行します。同時コマンドの競合は、アダプター側の直列化や比較更新で防ぎます。
3. 副作用計画ごとに、インスタンス ID と effect ID を組み合わせた安定キーで `step.do()` に対応付け、`executeEffect` に外部サービス用の context を注入します。
4. 成功後、安定した通知コマンド ID で `effectSucceeded` を呼び、確定状態を保存します。
5. 再開時は保存済みの副作用待ち状態を読み、同じ計画を再試行します。D1 に状態と履歴を保持する場合もこの境界を使用できます。

外部サービスの呼び出し成功と状態保存の間に中断する可能性があるため、外部サービス側の冪等キーにはインスタンス ID と effect ID を使用します。
エンジンは外部サービスに対する exactly-once 実行を保証しません。
