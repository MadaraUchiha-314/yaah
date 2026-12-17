/**
 * The web chat as the workers build serves it: the chat, plus the settings this browser
 * keeps and sends with every request, and the access-token prompt. Until a model is
 * configured it opens Settings instead of the chat.
 */
import type { ReactNode } from 'react';
import { useCallback, useMemo, useState } from 'react';

import { App } from '../app.tsx';
import type { ChatSession, SpeechPlayer } from '../use-chat.ts';
import type { TokenAsk } from './modal.tsx';
import { TokenDialog } from './modal.tsx';
import { SettingsScreen } from './settings-screen.tsx';
import type { AskToken } from './store.ts';
import { hasModel, loadSettings, settingsFetch } from './store.ts';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Props of {@link WorkersApp}. */
export interface WorkersAppProps {
  /** Opens the session, every request of it made through `fetch`. */
  readonly connect: (fetch: Fetch) => Promise<ChatSession>;
  readonly player?: SpeechPlayer | undefined;
  /** Where the settings and the browser key live (`localStorage`). */
  readonly storage: Storage;
  /** Where the access token lives (`sessionStorage`). */
  readonly session: Storage;
  readonly origin: string;
  readonly fetch: Fetch;
}

/** The token prompt's state, and the {@link AskToken} that opens it. */
function useTokenAsk(): readonly [TokenAsk | null, AskToken] {
  const [ask, setAsk] = useState<TokenAsk | null>(null);
  const askToken: AskToken = useCallback(
    (rejected: boolean) =>
      new Promise<string | null>((resolve: (token: string | null) => void) => {
        setAsk({
          rejected,
          answer: (token: string | null) => {
            setAsk(null);
            resolve(token);
          },
        });
      }),
    [],
  );
  return [ask, askToken];
}

/** The chat and its settings. */
export function WorkersApp(props: WorkersAppProps): ReactNode {
  const { storage } = props;
  const configured = (): boolean => hasModel(loadSettings(storage).doc);
  const [view, setView] = useState<'chat' | 'settings'>(() => (configured() ? 'chat' : 'settings'));
  const [first, setFirst] = useState(() => !configured());
  // A new session after each save, so the harness and its card follow the settings.
  const [generation, setGeneration] = useState(0);
  const [ask, askToken] = useTokenAsk();
  const fetch = useMemo(
    () => settingsFetch(props.fetch, storage, props.session, askToken),
    [props.fetch, storage, props.session, askToken],
  );
  const { connect } = props;
  const open = useCallback(() => connect(fetch), [connect, fetch]);
  const ready = !first;
  return (
    <>
      {ready && (
        <div hidden={view !== 'chat'}>
          <App
            key={generation}
            connect={open}
            player={props.player}
            onSettings={() => {
              setView('settings');
            }}
          />
        </div>
      )}
      {view === 'settings' && (
        <SettingsScreen
          storage={storage}
          origin={props.origin}
          first={first}
          onBack={
            ready
              ? () => {
                  setView('chat');
                }
              : undefined
          }
          onSaved={() => {
            setFirst(!configured());
            setGeneration(generation + 1);
          }}
          onForget={() => {
            setFirst(true);
          }}
        />
      )}
      <TokenDialog ask={ask} />
    </>
  );
}
