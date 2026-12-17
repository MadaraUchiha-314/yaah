import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';

import { t } from '../../../kernel/strings.ts';
import { ChatScreen } from './chat.tsx';
import { Button } from './components/ui/button.tsx';
import type { ChatSession, SpeechPlayer } from './use-chat.ts';

/** Props of {@link App}. */
export interface AppProps {
  /** Opens the session with the harness that serves this page. */
  readonly connect: () => Promise<ChatSession>;
  /** Plays spoken answers; without one the chat is silent. */
  readonly player?: SpeechPlayer | undefined;
  /** Opens the settings (the workers build); without it the chat offers none. */
  readonly onSettings?: (() => void) | undefined;
}

type Connection =
  | { readonly status: 'connecting' }
  | { readonly status: 'ready'; readonly session: ChatSession }
  | { readonly status: 'failed'; readonly reason: string };

/** The application: connects once, then shows the chat — or says why it cannot. */
export function App({ connect, player, onSettings }: AppProps): ReactNode {
  const [connection, setConnection] = useState<Connection>({ status: 'connecting' });
  useEffect(() => {
    let current = true;
    const open = async (): Promise<Connection> => {
      try {
        return { status: 'ready', session: await connect() };
      } catch (error) {
        return { status: 'failed', reason: error instanceof Error ? error.message : String(error) };
      }
    };
    const start = async (): Promise<void> => {
      const opened = await open();
      if (current) {
        setConnection(opened);
      }
    };
    void start();
    return (): void => {
      current = false;
    };
  }, [connect]);
  if (connection.status === 'ready') {
    return <ChatScreen session={connection.session} player={player} onSettings={onSettings} />;
  }
  return (
    <main className="grid h-dvh place-items-center p-6 text-center text-sm text-muted-foreground">
      {connection.status === 'connecting' ? (
        <p role="status">{t('web.connecting')}</p>
      ) : (
        <div className="grid justify-items-center gap-3">
          <p role="alert" className="text-destructive">
            {t('web.error.connect', { reason: connection.reason })}
          </p>
          {onSettings !== undefined && (
            <Button variant="outline" onClick={onSettings}>
              {t('web.settings.open')}
            </Button>
          )}
        </div>
      )}
    </main>
  );
}
