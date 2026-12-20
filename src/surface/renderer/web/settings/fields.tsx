/**
 * Form fields generated from the configuration's JSON schema (`configJsonSchema`), so the
 * settings screen covers every option the schema has and grows with it. Each field edits
 * one key of the document; a field shows its key's error inline, linked to the control.
 */
import type { ChangeEvent, ReactNode } from 'react';
import { createContext, useContext, useState } from 'react';

import { configJsonSchema } from '../../../../kernel/config-schema.ts';
import { t } from '../../../../kernel/strings.ts';
import { Button } from '../components/ui/button.tsx';
import { Input } from '../components/ui/input.tsx';
import type { Doc } from './store.ts';
import { getIn } from './store.ts';

type Schema = Readonly<Record<string, unknown>>;

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ROOT: Schema = (() => {
  const schema: unknown = configJsonSchema();
  return isSchema(schema) ? schema : {};
})();

/** Keys the form leaves out: hand-arranged elsewhere, or not on Workers (the TOML has them). */
const HIDDEN = new Set([
  'providers.openai.base_url',
  'providers.compatible',
  'o11y.log_file',
  'o11y.otlp_endpoint',
  'o11y.langfuse',
  'durable.mode',
  'durable.temporal',
]);

/** Hints under generated fields, by key. */
const HINTS: Readonly<Record<string, string>> = {
  'limits.max_open_tasks_per_caller': 'web.settings.operator-limit',
  'limits.max_requests_per_minute': 'web.settings.operator-limit',
};

/** The document being edited, its errors by key, and how to change one key. */
export interface Form {
  readonly doc: Doc;
  readonly errors: ReadonlyMap<string, string>;
  readonly set: (path: readonly string[], value: unknown) => void;
}

export const FormContext = createContext<Form>({
  doc: {},
  errors: new Map(),
  set: () => undefined,
});

/** The id of the control of `key`, which the error summary links to. */
export function fieldId(key: string): string {
  return `cfg-${key.replaceAll(/[^\w-]/gu, '-')}`;
}

/** The schema of the value at `path`. */
export function schemaAt(path: readonly string[]): Schema {
  let node: Schema = ROOT;
  for (const key of path) {
    const next: unknown = /^\d+$/u.test(key) ? node['items'] : getIn(node, ['properties', key]);
    node = isSchema(next) ? next : {};
  }
  return node;
}

/** A label, a control, a hint and the key's error, linked for assistive technology. */
export function FieldShell(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly hint?: string | undefined;
  readonly error: string | undefined;
  readonly control: (describedBy: string | undefined) => ReactNode;
}): ReactNode {
  const { id, hint, error } = props;
  const described = [hint === undefined ? '' : `${id}-hint`, error === undefined ? '' : `${id}-err`]
    .filter((part: string) => part !== '')
    .join(' ');
  return (
    <div className="my-2 grid gap-1">
      <label htmlFor={id} className="font-medium">
        {props.label}
      </label>
      {props.control(described === '' ? undefined : described)}
      {hint !== undefined && (
        <span id={`${id}-hint`} className="text-[13px] text-muted-foreground">
          {hint}
        </span>
      )}
      {error !== undefined && (
        <span id={`${id}-err`} className="text-[13px] text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}

/** What a number field holds: a number when the text is one, else the text, for the schema to refuse. */
function numberOf(text: string): unknown {
  if (text.trim() === '') {
    return undefined;
  }
  return /^-?\d+(?:\.\d+)?$/u.test(text.trim()) ? Number(text) : text;
}

const SELECT =
  'h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive';

/** A comma-separated list of strings, kept as typed until it parses. */
function ListInput(props: {
  readonly id: string;
  readonly value: unknown;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
  readonly onChange: (value: unknown) => void;
}): ReactNode {
  const [text, setText] = useState(Array.isArray(props.value) ? props.value.join(', ') : '');
  return (
    <Input
      id={props.id}
      value={text}
      aria-describedby={props.describedBy}
      aria-invalid={props.invalid}
      onChange={(event: ChangeEvent<HTMLInputElement>) => {
        setText(event.target.value);
        const items = event.target.value
          .split(',')
          .map((item: string) => item.trim())
          .filter((item: string) => item !== '');
        props.onChange(items.length === 0 ? undefined : items);
      }}
    />
  );
}

/** What a control of one key needs. */
interface ControlProps {
  readonly id: string;
  readonly schema: Schema;
  readonly value: unknown;
  readonly placeholder: string | undefined;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
  readonly set: (next: unknown) => void;
}

/** The control for one scalar or list key, chosen by its schema. */
function Control(props: ControlProps): ReactNode {
  const { id, schema, value, placeholder, set } = props;
  const common = { id, 'aria-describedby': props.describedBy, 'aria-invalid': props.invalid };
  const options = schema['enum'];
  if (Array.isArray(options)) {
    return (
      <select
        {...common}
        className={SELECT}
        value={typeof value === 'string' ? value : ''}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          set(event.target.value === '' ? undefined : event.target.value);
        }}
      >
        <option value="">{t('web.settings.default', { value: placeholder ?? '' })}</option>
        {options
          .filter((option: unknown) => typeof option === 'string')
          .map((option: string) => (
            <option key={option}>{option}</option>
          ))}
      </select>
    );
  }
  if (schema['type'] === 'array') {
    return <ListInput {...props} onChange={set} />;
  }
  if (schema['type'] === 'boolean') {
    return (
      <input
        {...common}
        type="checkbox"
        className="size-4 justify-self-start"
        checked={value === true}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          set(
            event.target.checked === (schema['default'] === true)
              ? undefined
              : event.target.checked,
          );
        }}
      />
    );
  }
  const numeric = schema['type'] === 'integer' || schema['type'] === 'number';
  return (
    <Input
      {...common}
      inputMode={numeric ? 'decimal' : undefined}
      placeholder={placeholder}
      value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
      onChange={(event: ChangeEvent<HTMLInputElement>) => {
        const text = event.target.value;
        set(numeric ? numberOf(text) : text === '' ? undefined : text);
      }}
    />
  );
}

/** One scalar or list key: its label, control, hint and error. */
export function ScalarField(props: {
  readonly path: readonly string[];
  readonly label?: ReactNode;
  readonly hint?: string | undefined;
  readonly placeholder?: string;
}): ReactNode {
  const form = useContext(FormContext);
  const { path } = props;
  const key = path.join('.');
  const id = fieldId(key);
  const schema = schemaAt(path);
  const error = form.errors.get(key);
  const fallback = schema['default'];
  const placeholder =
    props.placeholder ??
    (typeof fallback === 'string' || typeof fallback === 'number' ? String(fallback) : undefined);
  return (
    <FieldShell
      id={id}
      label={props.label ?? path.at(-1)}
      hint={props.hint}
      error={error}
      control={(describedBy: string | undefined) => (
        <Control
          id={id}
          schema={schema}
          value={getIn(form.doc, path)}
          placeholder={placeholder}
          describedBy={describedBy}
          invalid={error !== undefined}
          set={(next: unknown) => {
            form.set(path, next);
          }}
        />
      )}
    />
  );
}

/** A list of tables (MCP servers, sub-agents, providers): each in a fieldset, with Add and Remove. */
export function ObjectList(props: {
  readonly path: readonly string[];
  readonly title: (item: Readonly<Record<string, unknown>>, index: number) => string;
  readonly addLabel: string;
  readonly template: Readonly<Record<string, unknown>>;
}): ReactNode {
  const form = useContext(FormContext);
  const value = getIn(form.doc, props.path);
  const items: unknown[] = Array.isArray(value) ? value : [];
  return (
    <>
      {items.map((item: unknown, index: number) => {
        const title = props.title(isSchema(item) ? item : {}, index);
        return (
          // oxlint-disable-next-line react/no-array-index-key -- an item is its place in the list
          <fieldset key={index} className="mb-3 rounded-lg border px-4 py-2">
            <legend className="px-1 font-semibold">{title}</legend>
            <SchemaFields path={[...props.path, String(index)]} />
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const rest = items.filter((_: unknown, at: number) => at !== index);
                form.set(props.path, rest.length === 0 ? undefined : rest);
              }}
            >
              {t('web.settings.remove', { name: title })}
            </Button>
          </fieldset>
        );
      })}
      <Button
        variant="outline"
        onClick={() => {
          form.set(props.path, [...items, props.template]);
        }}
      >
        {props.addLabel}
      </Button>
    </>
  );
}

/** Every field of the value at `path`: a table's keys in schema order, or one field. */
export function SchemaFields({ path }: { readonly path: readonly string[] }): ReactNode {
  const schema = schemaAt(path);
  const properties = schema['properties'];
  if (!isSchema(properties)) {
    return <ScalarField path={path} />;
  }
  return Object.entries(properties).map(([key, child]: [string, unknown]) => {
    const at = [...path, key];
    const dotted = at.filter((part: string) => !/^\d+$/u.test(part)).join('.');
    if (HIDDEN.has(dotted) || !isSchema(child)) {
      return null;
    }
    if (isSchema(child['properties'])) {
      return (
        <fieldset key={key} className="mb-3 rounded-lg border px-4 py-2">
          <legend className="px-1 font-semibold">{key}</legend>
          <SchemaFields path={at} />
        </fieldset>
      );
    }
    if (
      child['type'] === 'array' &&
      isSchema(child['items']) &&
      child['items']['type'] === 'object'
    ) {
      return (
        <ObjectList
          key={key}
          path={at}
          title={(_item, index: number) => t('web.settings.item', { name: key, index: index + 1 })}
          addLabel={t('web.settings.add')}
          template={{}}
        />
      );
    }
    const hint = HINTS[dotted];
    return <ScalarField key={key} path={at} hint={hint === undefined ? undefined : t(hint)} />;
  });
}
