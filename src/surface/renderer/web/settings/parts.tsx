/**
 * The parts of the settings screen: the error summary, the Form / TOML tabs, the TOML view
 * and the draft being edited.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import { t } from '../../../../kernel/strings.ts';
import { Button } from '../components/ui/button.tsx';
import { Textarea } from '../components/ui/textarea.tsx';
import { fieldId } from './fields.tsx';
import type { Doc, Issue, Keys } from './store.ts';
import { fromToml, loadSettings, toToml } from './store.ts';

/** The view of the settings: the generated form, or the TOML text. */
export type Tab = 'form' | 'toml';

export const NOTICE = 'mb-4 rounded-lg border px-3 py-2.5';

/** The summary of a failed save; each entry links to its field, or to the TOML view. */
export function ErrorSummary(props: {
  readonly issues: readonly Issue[];
  readonly onGo: (key: string) => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [props.issues]);
  const count = props.issues.length;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`${NOTICE} border-destructive`}
      data-slot="error-summary"
    >
      <h2 className="mb-1 text-[0.95rem] font-semibold text-destructive">
        {count === 1 ? t('web.settings.errors.one') : t('web.settings.errors', { count })}
      </h2>
      <ul className="m-0 list-disc pl-5">
        {props.issues.map((issue: Issue) => (
          <li key={`${issue.key} ${issue.message}`}>
            <a
              href={`#${fieldId(issue.key)}`}
              className="text-destructive underline"
              onClick={(event) => {
                event.preventDefault();
                props.onGo(issue.key);
              }}
            >
              {issue.key === '' ? 'config.toml' : issue.key}
            </a>
            : {issue.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The Form / TOML tabs: arrow keys move between them. */
export function Tabs(props: { readonly tab: Tab; readonly onTab: (tab: Tab) => void }): ReactNode {
  const tabs: readonly Tab[] = ['form', 'toml'];
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = props.tab === 'form' ? 'toml' : 'form';
      props.onTab(next);
      document.querySelector<HTMLElement>(`#tab-${next}`)?.focus();
    }
  };
  return (
    <div role="tablist" aria-label={t('web.settings.view')} className="mb-4 flex gap-1 border-b">
      {tabs.map((tab: Tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          id={`tab-${tab}`}
          aria-controls={`panel-${tab}`}
          aria-selected={props.tab === tab}
          tabIndex={props.tab === tab ? 0 : -1}
          onKeyDown={keyDown}
          onClick={() => {
            props.onTab(tab);
          }}
          className="-mb-px border-b-2 border-transparent px-3 py-2 outline-none aria-selected:border-foreground aria-selected:font-semibold focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {t(`web.settings.tab.${tab}`)}
        </button>
      ))}
    </div>
  );
}

/** The TOML view: the same document as text; paste to import, copy or download to export. */
export function TomlPanel(props: {
  readonly text: string;
  readonly error: string | undefined;
  readonly onText: (text: string) => void;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(props.text);
    setCopied(true);
  };
  const download = (): void => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([props.text], { type: 'application/toml' }));
    link.download = 'config.toml';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <section id="panel-toml" role="tabpanel" aria-labelledby="tab-toml">
      <div className="my-2 grid gap-1">
        <label htmlFor="cfg-toml" className="font-medium">
          {t('web.settings.toml.label')}
        </label>
        <Textarea
          id="cfg-toml"
          spellCheck={false}
          className="min-h-88 font-mono text-[13px] md:text-[13px]"
          value={props.text}
          aria-invalid={props.error !== undefined}
          aria-describedby={props.error === undefined ? undefined : 'cfg-toml-err'}
          onChange={(event) => {
            props.onText(event.target.value);
          }}
        />
        {props.error !== undefined && (
          <span id="cfg-toml-err" className="text-[13px] text-destructive">
            {props.error}
          </span>
        )}
      </div>
      <div className="flex gap-2">
        <Button
          variant="outline"
          onClick={() => {
            void copy();
          }}
        >
          {copied ? t('web.settings.toml.copied') : t('web.settings.toml.copy')}
        </Button>
        <Button variant="outline" onClick={download}>
          {t('web.settings.toml.download')}
        </Button>
      </div>
    </section>
  );
}

/** The draft being edited: the document, its TOML text, the keys and the view state. */
export function useDraft(storage: Storage): {
  readonly doc: Doc;
  readonly keys: Keys;
  readonly text: string;
  readonly parseError: string | undefined;
  readonly setDoc: (doc: Doc) => void;
  readonly setKeys: (keys: Keys) => void;
  readonly setText: (text: string) => void;
  readonly reset: () => void;
} {
  const [{ doc, keys }, setSettings] = useState(() => loadSettings(storage));
  const [text, setTextState] = useState(() => toToml(doc));
  const [parseError, setParseError] = useState<string | undefined>(undefined);
  return {
    doc,
    keys,
    text,
    parseError,
    setDoc: (next: Doc) => {
      setSettings({ doc: next, keys });
      setTextState(toToml(next));
      setParseError(undefined);
    },
    setKeys: (next: Keys) => {
      setSettings({ doc, keys: next });
    },
    setText: (next: string) => {
      setTextState(next);
      try {
        setSettings({ doc: fromToml(next), keys });
        setParseError(undefined);
      } catch (error) {
        const reason = error instanceof Error ? (error.message.split('\n')[0] ?? '') : '';
        setParseError(t('web.settings.issue.parse', { reason }));
      }
    },
    reset: () => {
      const stored = loadSettings(storage);
      setSettings(stored);
      setTextState(toToml(stored.doc));
      setParseError(undefined);
    },
  };
}
