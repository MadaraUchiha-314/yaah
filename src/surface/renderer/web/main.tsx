/**
 * The browser entry point. The harness serves this page from its own origin, so the
 * session connects to wherever the page came from.
 *
 * `build:worker` builds this page in the `workers` mode: there the chat keeps its settings
 * in the browser and sends them with every request (`settings/`). Every other build (the
 * harness's `web-ui`) has a server with its own configuration, and no settings screen.
 */
// oxlint-disable-next-line import/no-unassigned-import -- the stylesheet is the import's whole purpose
import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { HarnessSession } from '../../session.ts';
import { App } from './app.tsx';
import { BASIC_CATALOG_ID } from './index.ts';
import { installBufferShim } from './lib/buffer-shim.ts';
import { PcmPlayer } from './lib/pcm-player.ts';
import { WorkersApp } from './settings/workers-app.tsx';
import type { ChatSession } from './use-chat.ts';

installBufferShim();

const player = new PcmPlayer();

const WORKERS = import.meta.env.MODE === 'workers';

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const connect = async (fetch?: Fetch): Promise<ChatSession> => {
  const session = await HarnessSession.connect(window.location.origin, {
    a2uiCatalogs: [BASIC_CATALOG_ID],
    longRunning: true,
    onSpeech: player.play,
    ...(fetch === undefined ? {} : { fetch }),
  });
  return {
    commands: session.commands,
    dashboardUrl: session.dashboardUrl,
    voice: session.voice,
    send: (input, view) => session.send(input, view),
    complete: (view) => session.complete(view),
    cancel: (view) => session.cancel(view),
    openTasks: () => session.openTasks(),
    follow: (taskId, signal) => session.follow(taskId, signal),
    // `/?attach` takes up the task that is already open on the harness.
    adopt: new URLSearchParams(window.location.search).has('attach'),
  };
};

const root = document.querySelector('#root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      {WORKERS ? (
        <WorkersApp
          connect={connect}
          player={player}
          storage={localStorage}
          session={sessionStorage}
          origin={window.location.origin}
          fetch={(input, init) => window.fetch(input, init)}
        />
      ) : (
        <App connect={() => connect()} player={player} />
      )}
    </StrictMode>,
  );
}
