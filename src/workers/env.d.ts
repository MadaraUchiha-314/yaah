import type * as main from './worker.ts';

// Types `exports` of `cloudflare:workers`, the tests' loopback to this Worker.
declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof main;
    }
    // Types `env` of `cloudflare:workers` and `cloudflare:test`: the bindings and vars.
    // oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- declaration merging
    interface Env extends main.Env {}
  }
}
