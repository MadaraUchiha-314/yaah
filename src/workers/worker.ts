/**
 * The Worker of the Cloudflare build: the front. Paths outside the API are the web chat,
 * served from the assets binding. The API paths and the session object are placeholders
 * that later tasks fill.
 */
import { DurableObject } from 'cloudflare:workers';

import type { AdmissionObject } from './admission.ts';

export { AdmissionObject } from './admission.ts';

export interface Env {
  ASSETS: Fetcher;
  SESSIONS: DurableObjectNamespace<SessionObject>;
  ADMISSION: DurableObjectNamespace<AdmissionObject>;
  YAAH_STORE: string;
  YAAH_MAX_OPEN_TASKS_PER_CALLER: string;
  YAAH_MAX_REQUESTS_PER_MINUTE: string;
}

/** The API paths; `run_worker_first` in `wrangler.jsonc` lists the same ones. */
const isApi = (path: string): boolean =>
  path === '/a2a' || path.startsWith('/a2a/') || path === '/.well-known/agent-card.json';

/** One per browser key: runs the harness. A stub until the session task. */
export class SessionObject extends DurableObject<Env> {}

const worker: ExportedHandler<Env> = {
  fetch(request, env) {
    if (!isApi(new URL(request.url).pathname)) {
      return env.ASSETS.fetch(request);
    }
    return Response.json({ error: 'not implemented' }, { status: 501 });
  },
};

export default worker;
