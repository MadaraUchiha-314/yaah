/**
 * The server of `bun run test:e2e:workers`: the Worker on `wrangler dev`, and a scripted
 * model provider for it to call.
 *
 * The session object calls only `https:` URLs that are not its own origin (the guarded
 * fetch), and Playwright cannot route a call the Worker makes. So the provider is a real
 * `https:` server on this machine, with a certificate made for this run. Wrangler's local
 * runtime trusts it through `NODE_EXTRA_CA_CERTS`, which Miniflare reads into workerd's
 * trusted certificates. Nothing in the Worker changes for the test: the guard sees an
 * ordinary `https:` URL on another origin.
 *
 * The operator's access token is set (`--var`), so the token dialog can be tested; specs
 * that are not about it put the token in `sessionStorage` first. Both values are fixtures.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { E2E_ACCESS_TOKEN, PROVIDER_PORT, WORKER_PORT } from './web-workers-fixtures.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'yaah-e2e-workers-'));
const cert = join(dir, 'cert.pem');
const key = join(dir, 'key.pem');

const made = spawnSync(
  'openssl',
  // workerd checks the key usage: without `serverAuth` the handshake fails.
  `req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1 -addext extendedKeyUsage=serverAuth -keyout ${key} -out ${cert}`.split(
    ' ',
  ),
  { stdio: 'ignore' },
);
if (made.status !== 0) {
  throw new Error('openssl could not make the test certificate.');
}

const REPLY = 'Hello from the scripted model on Workers. It streams in several pieces.';

/** Chat Completions chunks for `text`, word by word, as server-sent events. */
function replyStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const chunk = (delta: object, finish: string | null): Uint8Array =>
    encoder.encode(
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'm',
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`,
    );
  const words = REPLY.split(/(?<= )/u);
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(chunk({ role: 'assistant', content: '' }, null));
      for (const word of words) {
        controller.enqueue(chunk({ content: word }, null));
        // oxlint-disable-next-line no-await-in-loop -- one word at a time, so it streams
        await Bun.sleep(40);
      }
      controller.enqueue(chunk({}, 'stop'));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

Bun.serve({
  port: PROVIDER_PORT,
  hostname: '127.0.0.1',
  tls: { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') },
  fetch(request) {
    if (request.method === 'POST' && new URL(request.url).pathname === '/v1/chat/completions') {
      return new Response(replyStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('not found', { status: 404 });
  },
});

const wrangler = spawn(
  'npx',
  [
    'wrangler',
    'dev',
    `--port=${WORKER_PORT}`,
    '--ip=127.0.0.1',
    `--persist-to=${join(dir, 'state')}`,
    '--show-interactive-dev-session=false',
    `--var=YAAH_ACCESS_TOKEN:${E2E_ACCESS_TOKEN}`,
  ],
  {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, WRANGLER_SEND_METRICS: 'false' },
  },
);
wrangler.once('exit', (code) => process.exit(code ?? 1));
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    wrangler.kill(signal);
  });
}
