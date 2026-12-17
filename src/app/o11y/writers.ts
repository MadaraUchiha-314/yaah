/** Where the Node builds' logger writes: a file, or standard error. */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** A writer appending to `path`, created (with its directory) readable by the owner only. */
export function fileWriter(path: string): (line: string) => void {
  mkdirSync(dirname(path), { recursive: true });
  return (line: string): void => {
    appendFileSync(path, line, { mode: 0o600 });
  };
}

/** A writer to standard error. */
export function stderrWriter(line: string): void {
  process.stderr.write(line);
}
