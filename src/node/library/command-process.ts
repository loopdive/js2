// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Node's `process` has in a WASI command beside that of every program: arguments, an environment, an end and the standard streams. */
import type { LibraryFiles } from "./library-file.js";
import { observesPromises, own } from "./library-text.js";
import { PROCESS } from "./module-names.js";
import { COMMAND_PROCESS_USERS } from "./shipped-modules.js";
import type { ModuleUses } from "./outline.js";

/** By a part for standard streams: the streams, and the files of `lib/` behind them. */
const STREAM_PARTS = {
  "process/input": { streams: ["stdin"], modules: ["fs", "internal/fs/streams"] },
  "process/output": { streams: ["stdout", "stderr"], modules: ["internal/fs/sync_write_stream"] },
} as const;
/** Of `lib/`: what the parts can load. */
export const PROCESS_MODULES: readonly string[] = Object.values(STREAM_PARTS).flatMap(({ modules }) => modules);

/** Implicit process users include domains for exception capture and the test runner for stdout. */
export const usesProcess = (modules: ReadonlySet<string> | ModuleUses): boolean =>
  COMMAND_PROCESS_USERS.some((id) => modules.has(id));

/** Modules that start a child with a channel to it. */
const CHANNEL_USERS = ["child_process", "cluster"];

/** js2's own parts (`scripts/node/lib/runtime/`) that a library needs for this. */
export interface CommandProcess {
  readonly parts: readonly string[];
  readonly modules: ModuleUses;
  /** The statement that sets it up, where `load` is the `require` of `library`. */
  setUp(library: LibraryFiles, load: string): string;
}

const timerSetup: CommandProcess = {
  parts: ["process/timers"],
  modules: new Map([["timers", new Set<string>()]]),
  setUp: (library, load) => `${own(library, "process/timers")}(${load});`,
};

const commandEnvironment: CommandProcess = {
  parts: ["process/environment"],
  modules: new Map(),
  setUp: (library, load) => `${own(library, "process/environment")}(${load});`,
};

/** For a program with these `uses` of Node's modules, undefined where none is of Node's `process`. */
export function commandProcess(uses: ModuleUses): CommandProcess | undefined {
  const members = uses.get(PROCESS);
  if (members === undefined && !usesProcess(uses)) {
    // totalmem reads the command's environment without needing streams or exit handlers.
    const os = uses.get("os");
    const memory = os === "all" || os?.has("totalmem");
    if (!observesPromises(uses)) return memory ? commandEnvironment : undefined;
    if (!memory) return timerSetup;
  }
  const stdout = uses.has("test");
  const streams = Object.entries(STREAM_PARTS).filter(
    ([, { streams }]) =>
      members === "all" || streams.some((name) => members?.has(name) || (stdout && name === "stdout")),
  );
  const makers = streams.map(([part]) => part);
  // A process that another one forked talks with that one from its start.
  const channel = CHANNEL_USERS.some((id) => uses.has(id)) ? ["process/channel"] : [];
  // The parts say themselves what they take of them.
  const modules = streams.flatMap(([, { modules }]) => modules);
  return {
    parts: [
      "entry",
      ...commandEnvironment.parts,
      "process/ending",
      ...timerSetup.parts,
      "process/streams",
      ...makers,
      ...channel,
    ],
    modules: new Map([
      ...timerSetup.modules,
      ...modules.map((id) => [id, new Set<string>()] as const),
      ...(channel.length > 0 ? [["child_process", new Set(["_forkChild"])] as const] : []),
    ]),
    setUp: (library, load) => {
      const made = makers.map((part) => `...${own(library, part)}(${load})`).join(", ");
      return `${commandEnvironment.setUp(library, load)}
${own(library, "process/ending")}(${load}, ${own(library, "entry")});
${timerSetup.setUp(library, load)}
${own(library, "process/streams")}(${load}, { ${made} });
${channel.map((part) => `${own(library, part)}(${load});\n`).join("")}`;
    },
  };
}
