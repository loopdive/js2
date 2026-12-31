// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { SizeRequest } from "./optimized-build.js";
import type { LinkedProgram } from "./program-link.js";

/** Every keystroke invalidates earlier work, even before the next build starts. */
export class LiveEdits {
  private timer?: ReturnType<typeof setTimeout>;
  private revision = 0;

  cancel(): void {
    clearTimeout(this.timer);
    this.revision++;
  }

  schedule(rebuild: () => void): void {
    this.cancel();
    this.timer = setTimeout(rebuild, 1000);
  }

  begin(): () => boolean {
    this.cancel();
    const revision = this.revision;
    return () => revision === this.revision;
  }
}

/** Only send edited files. The list of paths also captures removals and source order. */
export interface BuildDelta extends Omit<SizeRequest, "sources"> {
  readonly paths: string[];
  readonly changed: LinkedProgram;
}

export function changesTo({ sources, entry, options }: SizeRequest, previous: LinkedProgram): BuildDelta {
  const paths = Object.keys(sources);
  const changed = Object.fromEntries(
    paths.filter((path) => sources[path] !== previous[path]).map((path) => [path, sources[path]!]),
  );
  return { paths, changed, entry, options };
}

export function applyChanges({ paths, changed }: BuildDelta, previous: LinkedProgram): LinkedProgram {
  return Object.fromEntries(paths.map((path) => [path, changed[path] ?? previous[path]!]));
}
