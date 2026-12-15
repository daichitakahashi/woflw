import * as v from "valibot";
import type { WorkflowDescription } from "../../src/workflow.ts";
import { workflow } from "../../src/workflow.ts";

const text = v.pipe(v.string(), v.trim(), v.minLength(1, "入力してください"));
export const sealRequest = workflow(({ step }) => ({
  name: "seal-request",
  title: "捺印申請",
  description: "申請から承認、完了報告までの流れを実際に試せます。",
  steps: {
    request: step(v.object({ documentKey: text, destination: text }), {
      assignee: "seal-requesters",
      title: "申請",
      description: "書類と提出先を指定",
      actionLabel: "申請する",
      effect: true,
      form: {
        documentKey: {
          label: "申請書類のキー",
          placeholder: "documents/契約書.pdf",
          description: "保存済み書類を識別するキーを入力します。",
          example: "documents/業務委託契約書.pdf",
        },
        destination: {
          label: "提出先",
          placeholder: "例：株式会社サンプル",
          example: "株式会社サンプル",
        },
      },
    }),
    approval: step(v.object({}), {
      assignee: "seal-approvers",
      title: "承認",
      description: "申請内容を確認",
      actionLabel: "承認して次へ",
    }),
    completion: step(v.object({ scannedDocumentKey: text }), {
      title: "完了報告",
      description: "捺印済み書類を登録",
      actionLabel: "完了報告を提出",
      effect: true,
      form: {
        scannedDocumentKey: {
          label: "捺印済み書類のキー",
          placeholder: "documents/契約書_捺印済み.pdf",
          example: "documents/契約書_捺印済み.pdf",
        },
      },
    }),
  },
}));

export const expenseRequest = workflow(({ step }) => ({
  name: "expense-request",
  title: "経費精算",
  description: "経費の申請、承認、支払記録、受領確認を試せます。",
  steps: {
    claim: step(
      v.object({
        purpose: text,
        amount: v.pipe(
          v.number("金額を入力してください"),
          v.integer("整数で入力してください"),
          v.minValue(1, "1 円以上で入力してください"),
        ),
        receiptKey: text,
      }),
      {
        title: "経費申請",
        description: "用途・金額・領収書を指定",
        actionLabel: "経費を申請",
        effect: true,
        form: {
          purpose: {
            label: "用途",
            placeholder: "例：取引先訪問の交通費",
            example: "取引先訪問の交通費",
          },
          amount: {
            label: "金額（円）",
            type: "number",
            placeholder: "例：3200",
            example: 3200,
          },
          receiptKey: {
            label: "領収書のキー",
            placeholder: "receipts/交通費.pdf",
            example: "receipts/交通費.pdf",
          },
        },
      },
    ),
    managerReview: step(v.object({}), {
      title: "経費承認",
      description: "経費内容を確認",
      actionLabel: "経費を承認",
    }),
    payment: step(v.object({ transferReference: text }), {
      title: "支払記録",
      description: "振込の参照番号を登録",
      actionLabel: "支払を記録",
      effect: true,
      form: {
        transferReference: {
          label: "振込参照番号",
          placeholder: "例：TRANSFER-001",
          example: "TRANSFER-001",
        },
      },
    }),
    confirmation: step(v.object({}), {
      title: "受領確認",
      description: "支払の受領を確認",
      actionLabel: "受領を確認して完了",
    }),
  },
}));

export const workflows: readonly WorkflowDescription[] = [
  sealRequest,
  expenseRequest,
];
export function getWorkflow(name: string) {
  return workflows.find((definition) => definition.name === name);
}
