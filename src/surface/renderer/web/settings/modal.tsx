/**
 * The settings screen's dialogs: a modal that keeps the focus inside it and closes on
 * Escape, the "Forget settings" confirmation and the access-token prompt.
 */
import type { KeyboardEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import { t } from '../../../../kernel/strings.ts';
import { Button } from '../components/ui/button.tsx';
import { Input } from '../components/ui/input.tsx';

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A modal `<dialog>`: open while `open`, closed by Escape through `onClose`. */
export function Modal(props: {
  readonly open: boolean;
  readonly labelledBy: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (props.open && dialog?.open === false) {
      dialog.showModal();
      dialog.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    } else if (!props.open && dialog?.open === true) {
      dialog.close();
    }
  }, [props.open]);
  // The page behind is inert while the dialog is modal; Tab also wraps inside it.
  const trap = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Tab') {
      return;
    }
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const [first, last] = [all[0], all.at(-1)];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby={props.labelledBy}
      onKeyDown={trap}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      className="m-auto w-[min(26rem,92vw)] rounded-lg border bg-card p-5 text-foreground backdrop:bg-black/45"
    >
      {props.children}
    </dialog>
  );
}

/** "Forget settings?": confirm, then both entries go. */
export function ForgetDialog(props: {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly onForget: () => void;
}): ReactNode {
  return (
    <Modal open={props.open} labelledBy="forget-title" onClose={props.onCancel}>
      <h2 id="forget-title" className="mb-1.5 text-[1.05rem] font-semibold">
        {t('web.settings.forget.title')}
      </h2>
      <p className="mb-4">{t('web.settings.forget.body')}</p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={props.onCancel}>
          {t('web.settings.cancel')}
        </Button>
        <Button variant="destructive" onClick={props.onForget}>
          {t('web.settings.forget.confirm')}
        </Button>
      </div>
    </Modal>
  );
}

/** What the token prompt is waiting for: an answer, and whether a token was refused. */
export interface TokenAsk {
  readonly rejected: boolean;
  readonly answer: (token: string | null) => void;
}

/** The access-token prompt's field and its error. */
function TokenField(props: {
  readonly token: string;
  readonly rejected: boolean;
  readonly onToken: (token: string) => void;
}): ReactNode {
  return (
    <>
      <div className="my-2 grid gap-1">
        <label htmlFor="access-token" className="font-medium">
          {t('web.token.label')}
        </label>
        <Input
          id="access-token"
          type="password"
          autoComplete="off"
          required
          value={props.token}
          aria-describedby={props.rejected ? 'access-token-err' : undefined}
          aria-invalid={props.rejected}
          onChange={(event) => {
            props.onToken(event.target.value);
          }}
        />
      </div>
      {props.rejected && (
        <p id="access-token-err" className="text-[13px] text-destructive">
          {t('web.token.rejected')}
        </p>
      )}
    </>
  );
}

/** The access-token prompt: one field, kept for this browser session by the caller. */
export function TokenDialog({ ask }: { readonly ask: TokenAsk | null }): ReactNode {
  const [token, setToken] = useState('');
  const answer = (value: string | null): void => {
    setToken('');
    ask?.answer(value);
  };
  return (
    <Modal
      open={ask !== null}
      labelledBy="token-title"
      onClose={() => {
        answer(null);
      }}
    >
      <h2 id="token-title" className="mb-1.5 text-[1.05rem] font-semibold">
        {t('web.token.title')}
      </h2>
      <p className="mb-3 text-[13px] text-muted-foreground">{t('web.token.body')}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          answer(token);
        }}
      >
        <TokenField token={token} rejected={ask?.rejected === true} onToken={setToken} />
        <div className="mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              answer(null);
            }}
          >
            {t('web.settings.cancel')}
          </Button>
          <Button type="submit">{t('web.token.continue')}</Button>
        </div>
      </form>
    </Modal>
  );
}
