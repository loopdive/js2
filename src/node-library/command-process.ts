// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Node's `process` has in a WASI command beside that of every program: arguments, an environment, an end and the standard streams. */
import type { LibraryFiles } from "./library-file.js";
import { own } from "./library-text.js";
import { PROCESS } from "./module-names.js";
import type { ModuleUses } from "./outline.js";

/** By a part for standard streams: the streams, and the files of `lib/` behind them. */
const STREAM_PARTS = {
  "process/input": { streams: ["stdin"], modules: ["fs", "internal/fs/streams"] },
  "process/output": { streams: ["stdout", "stderr"], modules: ["internal/fs/sync_write_stream"] },
} as const;
/** Of `lib/`: what the parts can load. */
export const PROCESS_MODULES: readonly string[] = Object.values(STREAM_PARTS).flatMap(({ modules }) => modules);

/** The cluster primary and child processes need argv and the environment. The test runner also writes to stdout. */
export const usesProcess = (modules: ReadonlySet<string> | ModuleUses): boolean =>
  modules.has("test") || modules.has("cluster") || modules.has("child_process");

/** js2's own parts (`scripts/node-lib/runtime/`) that a library needs for this. */
export interface CommandProcess {
  readonly parts: readonly string[];
  readonly modules: ModuleUses;
  /** The statement that sets it up, where `load` is the `require` of `library`. */
  setUp(library: LibraryFiles, load: string): string;
}

/** For a program with these `uses` of Node's modules, undefined where none is of Node's `process`. */
export function commandProcess(uses: ModuleUses): CommandProcess | undefined {
  const members = uses.get(PROCESS);
  if (members === undefined && !usesProcess(uses)) return undefined;
  const stdout = uses.has("test");
  const streams = Object.entries(STREAM_PARTS).filter(
    ([, { streams }]) =>
      members === "all" || streams.some((name) => members?.has(name) || (stdout && name === "stdout")),
  );
  const makers = streams.map(([part]) => part);
  // The parts say themselves what they take of them.
  const modules = ["timers", ...streams.flatMap(([, { modules }]) => modules)];
  return {
    parts: ["entry", "process/environment", "process/ending", "process/streams", ...makers],
    modules: new Map(modules.map((id) => [id, new Set<string>()])),
    setUp: (library, load) => {
      const made = makers.map((part) => `...${own(library, part)}(${load})`).join(", ");
      return `${own(library, "process/environment")}(${load});
${own(library, "process/ending")}(${load}, ${own(library, "entry")});
${own(library, "process/streams")}(${load}, { ${made} });
`;
    },
  };
}
