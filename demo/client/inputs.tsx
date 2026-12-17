import { type ReactNode, useId, useState } from "react";
import { getDescription } from "valibot";
import type { InputComponentProps, InputRegistry } from "woflw/react";

function FieldLayout({
  field,
  issues,
  error,
  children,
}: Pick<InputComponentProps, "field" | "issues"> & {
  error?: string;
  children: (props: {
    id: string;
    "aria-describedby": string;
    "aria-invalid": boolean;
  }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const message = error || issues.map((issue) => issue.message).join("、");
  return (
    <div className="field">
      <label htmlFor={id}>
        {field.label}
        <span className={field.required ? "required" : "optional"}>
          {field.required ? "必須" : "任意"}
        </span>
      </label>
      {children({
        id,
        "aria-describedby": hintId,
        "aria-invalid": Boolean(message),
      })}
      <p id={hintId} className={message ? "field-error" : "field-hint"}>
        {message || field.metadata?.description || getDescription(field.schema)}
      </p>
    </div>
  );
}

function TextInput(props: InputComponentProps) {
  const { value, field, disabled, onChange, onClear } = props;
  const attributes = {
    value: typeof value === "string" ? value : "",
    placeholder: field.metadata?.placeholder,
    disabled,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      const text = event.currentTarget.value;
      if (text === "" && !field.required) onClear();
      else onChange(text);
    },
  };
  return (
    <FieldLayout {...props}>
      {(control) =>
        field.metadata?.type === "textarea" ? (
          <textarea {...control} {...attributes} rows={3} />
        ) : (
          <input {...control} {...attributes} type="text" />
        )
      }
    </FieldLayout>
  );
}

function NumberInput(props: InputComponentProps) {
  return (
    <FieldLayout {...props}>
      {(control) => (
        <input
          {...control}
          type="number"
          step="any"
          value={typeof props.value === "number" ? props.value : ""}
          placeholder={props.field.metadata?.placeholder}
          disabled={props.disabled}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (Number.isFinite(value)) props.onChange(value);
            else if (props.field.required) props.onChange(undefined);
            else props.onClear();
          }}
        />
      )}
    </FieldLayout>
  );
}

function BooleanInput(props: InputComponentProps) {
  return (
    <FieldLayout {...props}>
      {(control) => (
        <select
          {...control}
          value={typeof props.value === "boolean" ? String(props.value) : ""}
          disabled={props.disabled}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === "") props.onClear();
            else props.onChange(value === "true");
          }}
        >
          <option value="">選択してください</option>
          <option value="true">はい</option>
          <option value="false">いいえ</option>
        </select>
      )}
    </FieldLayout>
  );
}

function JsonInput(props: InputComponentProps) {
  const { value, onChange, onClear } = props;
  const [draft, setDraft] = useState<{
    value: unknown;
    text: string;
    error: string;
  }>();
  const current = draft && Object.is(draft.value, value) ? draft : undefined;
  const error = current?.error ?? "";
  return (
    <FieldLayout {...props} error={error}>
      {(control) => (
        <textarea
          {...control}
          ref={(element) => element?.setCustomValidity(error)}
          value={current?.text ?? JSON.stringify(value, null, 2) ?? ""}
          placeholder={props.field.metadata?.placeholder ?? "JSON で入力"}
          disabled={props.disabled}
          rows={3}
          onChange={(event) => {
            const text = event.currentTarget.value;
            if (text.trim() === "") {
              setDraft(undefined);
              onClear();
              return;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch {
              setDraft({
                value,
                text,
                error: "有効な JSON を入力してください。",
              });
              return;
            }
            setDraft({ value: parsed, text, error: "" });
            onChange(parsed);
          }}
        />
      )}
    </FieldLayout>
  );
}

export const inputRegistry = {
  components: {
    string: TextInput,
    text: TextInput,
    textarea: TextInput,
    number: NumberInput,
    boolean: BooleanInput,
  },
  fallback: JsonInput,
} satisfies InputRegistry;
