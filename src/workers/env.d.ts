import type * as main from './worker.ts';

// Types `exports` of `cloudflare:workers`, the tests' loopback to this Worker.
declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof main;
    }
  }
}
