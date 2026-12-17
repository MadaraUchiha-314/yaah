/**
 * The Worker of the Cloudflare build. Paths outside the API are the web chat, served from
 * the assets binding; the API paths go through the front (`front.ts`).
 */
import type { AdmissionObject } from './admission.ts';
import { CARD_PATH, front } from './front.ts';
import type { SessionObject } from './session.ts';

export { AdmissionObject } from './admission.ts';
export { SessionObject } from './session.ts';

export interface Env {
  ASSETS: Fetcher;
  SESSIONS: DurableObjectNamespace<SessionObject>;
  ADMISSION: DurableObjectNamespace<AdmissionObject>;
  YAAH_STORE: string;
  YAAH_MAX_OPEN_TASKS_PER_CALLER: string;
  YAAH_MAX_REQUESTS_PER_MINUTE: string;
  /** A secret: when set, the API needs `Authorization: Bearer <token>`. */
  YAAH_ACCESS_TOKEN?: string;
  /** Origins allowed besides the Worker's own, comma-separated. */
  YAAH_ALLOWED_ORIGINS?: string;
}

/** The API paths; `run_worker_first` in `wrangler.jsonc` lists the same ones. */
const isApi = (path: string): boolean =>
  path === '/a2a' || path.startsWith('/a2a/') || path === CARD_PATH;

const worker: ExportedHandler<Env> = {
  fetch(request, env) {
    if (!isApi(new URL(request.url).pathname)) {
      return env.ASSETS.fetch(request);
    }
    return front(request, env);
  },
};

export default worker;
