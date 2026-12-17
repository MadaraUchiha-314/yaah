/**
 * Stands in, in the Worker bundle, for a module that runs only on Node: `alias` in
 * `wrangler.jsonc` maps such a module here, so wrangler does not bundle it. The settings
 * rules refuse every setting that would load one (`durable.mode`, stdio MCP servers), so
 * this throws only if that guard is ever bypassed.
 */
throw new Error('This module runs only on Node; the Cloudflare Workers build leaves it out.');
