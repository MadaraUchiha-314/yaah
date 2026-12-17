/**
 * What the Workers end-to-end run shares between its server (`web-workers-serve.ts`) and
 * its specs. Every value is a fixture, not a secret.
 */

/** Where `wrangler dev` serves the Worker. */
export const WORKER_PORT = 8788;
export const WORKER_URL: string = `http://127.0.0.1:${WORKER_PORT}`;
/** Where the scripted model provider listens, over https. */
export const PROVIDER_PORT = 9788;
/** The operator's access token on this run. */
export const E2E_ACCESS_TOKEN = 'e2e-access-token';
/** The fake provider key of the testing plan. */
export const KEY = 'sk-test-issue14';

/** A configuration whose model is the scripted provider, its key named `SCRIPTED_KEY`. */
export const SCRIPTED_TOML: string = `[model]
llm = "scripted/m"

[[providers.compatible]]
id = "scripted"
base_url = "https://127.0.0.1:${PROVIDER_PORT}/v1"
api_key_env = "SCRIPTED_KEY"
models = ["m"]
`;
