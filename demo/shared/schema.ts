import * as v from "valibot";

// The UI imports only schemas and presentation metadata; handler code stays on the server.
const text = v.pipe(v.string(), v.trim(), v.minLength(1, "入力してください"));
export const requestSchema = v.object({ documentKey: text, destination: text });
export const completionSchema = v.object({ scannedDocumentKey: text });
export const stepInfo = {
  request: { label: "申請", description: "書類と提出先を指定" },
  approval: { label: "承認", description: "申請内容を確認" },
  completion: { label: "完了報告", description: "捺印済み書類を登録" },
} as const;
