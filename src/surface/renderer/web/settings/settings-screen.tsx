/**
 * The settings screen of the web chat on Workers, built from the locked prototype
 * (`docs/specs/issue-14/design/settings.html`): a form view and a TOML view of one
 * configuration, the keys, validation on save with inline errors and a focused summary,
 * and "Forget settings".
 */
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { t } from '../../../../kernel/strings.ts';
import { Button } from '../components/ui/button.tsx';
import type { Form } from './fields.tsx';
import { FormContext, fieldId } from './fields.tsx';
import { SettingsForm, sectionOf } from './groups.tsx';
import { ForgetDialog } from './modal.tsx';
import type { Tab } from './parts.tsx';
import { ErrorSummary, NOTICE, Tabs, TomlPanel, useDraft } from './parts.tsx';
import type { Issue } from './store.ts';
import { forgetSettings, saveSettings, settingsIssues, withValue } from './store.ts';

/** Props of {@link SettingsScreen}. */
export interface SettingsScreenProps {
  readonly storage: Storage;
  /** The Worker's origin, which no configured URL may be. */
  readonly origin: string;
  /** No model is configured yet: the first-visit notice shows. */
  readonly first: boolean;
  /** Back to the chat; absent while there is no chat to go back to. */
  readonly onBack?: (() => void) | undefined;
  readonly onSaved: () => void;
  readonly onForget: () => void;
}

type Status = 'editing' | 'errors' | 'saved';

/** Everything the screen holds, and what its buttons and links do. */
interface Screen {
  readonly draft: ReturnType<typeof useDraft>;
  readonly form: Form;
  readonly tab: Tab;
  readonly setTab: (tab: Tab) => void;
  readonly status: Status;
  readonly issues: readonly Issue[];
  readonly open: ReadonlySet<string>;
  readonly setOpen: (open: ReadonlySet<string>) => void;
  readonly go: (key: string) => void;
  readonly save: () => void;
  readonly reset: () => void;
}

/** The state of the screen. */
function useSettingsScreen(props: SettingsScreenProps): Screen {
  const draft = useDraft(props.storage);
  const [tab, setTab] = useState<Tab>('form');
  const [status, setStatus] = useState<Status>('editing');
  const [issues, setIssues] = useState<readonly Issue[]>([]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const errors = useMemo(
    () => new Map(issues.map((issue: Issue) => [issue.key, issue.message])),
    [issues],
  );
  const form: Form = {
    doc: draft.doc,
    errors,
    set: (path: readonly string[], value: unknown): void => {
      draft.setDoc(withValue(draft.doc, path, value));
    },
  };
  // A summary link opens what holds the field, then moves the focus to it.
  const go = (key: string): void => {
    const target = document.querySelector<HTMLElement>(`#${fieldId(key)}`);
    const section = sectionOf(key);
    flushSync(() => {
      setTab(target === null ? 'toml' : 'form');
      setOpen(new Set([...open, ...(section === undefined ? [] : [section])]));
    });
    (target ?? document.querySelector<HTMLElement>('#cfg-toml'))?.focus();
  };
  const save = (): void => {
    const found =
      draft.parseError === undefined
        ? settingsIssues(draft.doc, props.origin)
        : [{ key: '', message: draft.parseError }];
    setIssues(found);
    if (found.length > 0) {
      setStatus('errors');
      setTab(draft.parseError === undefined ? 'form' : 'toml');
      const sections = found.map((issue: Issue) => sectionOf(issue.key) ?? '');
      setOpen(new Set([...open, ...sections]));
      return;
    }
    saveSettings(props.storage, { doc: draft.doc, keys: draft.keys });
    setStatus('saved');
    props.onSaved();
  };
  const reset = (): void => {
    draft.reset();
    setIssues([]);
    setStatus('editing');
  };
  return { draft, form, tab, setTab, status, issues, open, setOpen, go, save, reset };
}

/** The bottom row: Forget settings, then Cancel and Save. */
function Actions(props: {
  readonly onForget: () => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}): ReactNode {
  return (
    <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-between">
      <Button variant="destructive" onClick={props.onForget}>
        {t('web.settings.forget')}
      </Button>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="outline" onClick={props.onCancel}>
          {t('web.settings.cancel')}
        </Button>
        <Button onClick={props.onSave}>{t('web.settings.save')}</Button>
      </div>
    </div>
  );
}

/** The notices above the tabs: first visit, saved, or the summary of a failed save. */
function Notices(props: {
  readonly first: boolean;
  readonly status: Status;
  readonly issues: readonly Issue[];
  readonly onGo: (key: string) => void;
}): ReactNode {
  return (
    <>
      {props.first && props.status === 'editing' && (
        <p role="status" className={`${NOTICE} border-attention bg-attention-soft text-attention`}>
          {t('web.settings.first')}
        </p>
      )}
      {props.status === 'saved' && (
        <p role="status" className={`${NOTICE} border-ok bg-ok-soft text-ok`}>
          {t('web.settings.saved')}
        </p>
      )}
      {props.status === 'errors' && <ErrorSummary issues={props.issues} onGo={props.onGo} />}
    </>
  );
}

/** The bar above the screen, with the way back to the chat. */
function ScreenHeader({ onBack }: { readonly onBack: (() => void) | undefined }): ReactNode {
  return (
    <header className="flex items-center justify-between border-b px-4 py-2.5">
      <span className="font-semibold tracking-tight">{t('agent.name')}</span>
      {onBack !== undefined && (
        <Button variant="outline" onClick={onBack}>
          {t('web.settings.back')}
        </Button>
      )}
    </header>
  );
}

/** The form view of the settings. */
function FormPanel({ screen }: { readonly screen: Screen }): ReactNode {
  const { draft, open, setOpen } = screen;
  return (
    <FormContext value={screen.form}>
      <section
        id="panel-form"
        role="tabpanel"
        aria-labelledby="tab-form"
        hidden={screen.tab !== 'form'}
      >
        <SettingsForm
          keys={draft.keys}
          onKeys={draft.setKeys}
          open={open}
          onOpen={(id: string, isOpen: boolean) => {
            setOpen(new Set([...open, id].filter((at: string) => isOpen || at !== id)));
          }}
        />
      </section>
    </FormContext>
  );
}

/** The settings screen. */
export function SettingsScreen(props: SettingsScreenProps): ReactNode {
  const screen = useSettingsScreen(props);
  const { draft } = screen;
  const [forgetting, setForgetting] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (screen.status === 'saved') {
      title.current?.focus();
    }
  }, [screen.status]);
  return (
    <div className="min-h-dvh">
      <ScreenHeader onBack={props.onBack} />
      <main className="mx-auto max-w-[44rem] p-3 sm:p-4">
        <h1 ref={title} tabIndex={-1} className="mt-1 mb-4 text-[1.35rem] font-semibold">
          {t('web.settings.title')}
        </h1>
        <Notices
          first={props.first}
          status={screen.status}
          issues={screen.issues}
          onGo={screen.go}
        />
        <Tabs tab={screen.tab} onTab={screen.setTab} />
        <FormPanel screen={screen} />
        {screen.tab === 'toml' && (
          <TomlPanel text={draft.text} error={draft.parseError} onText={draft.setText} />
        )}
        <Actions
          onForget={() => {
            setForgetting(true);
          }}
          onCancel={() => {
            screen.reset();
            props.onBack?.();
          }}
          onSave={screen.save}
        />
      </main>
      <ForgetDialog
        open={forgetting}
        onCancel={() => {
          setForgetting(false);
        }}
        onForget={() => {
          forgetSettings(props.storage);
          setForgetting(false);
          screen.reset();
          props.onForget();
        }}
      />
    </div>
  );
}
