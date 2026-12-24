// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Node's own modules as program text: each file of `lib/` unmodified, in the function Node wraps it in, behind a loader
 * and js2's own bindings (`runtime/`). The text is one expression, a `require` for those modules.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import type { LibraryFile, NodeLibrary } from "./lib-source.mts";
import { primordialsText } from "./primordials.mts";

const RUNTIME = fileURLToPath(new URL("runtime/", import.meta.url));

/** The parameters of the function around each file of `lib/` (`BuiltinLoader::LookupAndCompile`). */
export const LIBRARY_PARAMETERS = "exports, require, module, process, internalBinding, primordials";

/** The module that is the loader; `runtime/loader.js` stands for it. */
const LOADER_ID = "internal/bootstrap/realm";

export const wrap = (parameters: string, body: string): string => `function (${parameters}) {\n${body}\n}`;

/** The files Node runs for each context, before its loader, and what they get. */
const PER_CONTEXT = "internal/per_context/";
const PER_CONTEXT_PARAMETERS = "exports, primordials, privateSymbols, perIsolateSymbols";

/** The file `id` of `lib/` as the function Node makes of it, for each context called as every other. */
export const wrapLibraryFile = (text: string, id = ""): string =>
  id.startsWith(PER_CONTEXT)
    ? wrap(
        LIBRARY_PARAMETERS,
        `(${wrap(PER_CONTEXT_PARAMETERS, text)})(exports, primordials, internalBinding("util").privateSymbols, internalBinding("symbols"));`,
      )
    : wrap(LIBRARY_PARAMETERS, text);

const runtimeSource = (name: string): string => readFileSync(join(RUNTIME, `${name}.js`), "utf8");

/** What `runtime/<name>.js` exports, as an expression. */
export const own = (name: string): string =>
  `(${wrap("module", `${runtimeSource(name)}\nreturn module.exports;`)})({ exports: {} })`;

export const table = (entries: readonly (readonly [string, string])[]): string =>
  `{\n${entries.map(([key, value]) => `${JSON.stringify(key)}: ${value}`).join(",\n")}\n}`;

/** js2's binding `name`, or undefined when there is none. */
function bindingSource(name: string): string | undefined {
  const path = join(RUNTIME, "bindings", `${name}.js`);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/**
 * js2's own functions that its part of Node calls (`private-entries.ts`), for a run of the program in Node, which only
 * loads it: no value has an internal slot, and no job waits.
 */
const OWN_FUNCTIONS = {
  __js2wasm_has_slot: (): boolean => false,
  __js2wasm_run_jobs: (): void => {},
  __js2wasm_slot: (): undefined => undefined,
};

const PART_PARAMETERS = "module, absent, absentValues";
const BINDING_PARAMETERS = `${PART_PARAMETERS}, requireBuiltin`;
const PROCESS_PARAMETERS = `${BINDING_PARAMETERS}, cwd`;

/** The members of js2's part of Node that `source` makes, from running it here. */
function membersOf(source: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  const absent = (object: object, members: readonly string[]): void => {
    for (const member of members) Object.defineProperty(object, member, { value: undefined });
  };
  new Function(...PART_PARAMETERS.split(", "), source)(module, absent, absent);
  return module.exports;
}

/** Whether `object` has the member at `path`, or declares one on the way absent. */
function answers(object: object, [name, ...rest]: readonly string[]): boolean {
  if (!(name! in object)) return false;
  // A getter may ask for a module, which is not there yet.
  if (rest.length === 0) return true;
  const value = Reflect.get(object, name!) as unknown;
  return value === undefined || answers(Object(value) as object, rest);
}

/**
 * Throws where one of `files` reads a member that js2's binding or `process` neither has nor declares absent, or an
 * option without a default: at run time it would read `undefined` and go on.
 */
function checkMembers(files: readonly LibraryFile[]): void {
  const known = new Map<string, Record<string, unknown>>();
  const defaults = (membersOf(bindingSource("options")!).getCLIOptionsValues as () => object)();
  const processMembers = membersOf(runtimeSource("process"));
  const unknown: string[] = [];
  for (const { id, bindings, options, process } of files) {
    for (const { name, members } of bindings) {
      const source = bindingSource(name);
      if (source === undefined) continue;
      if (!known.has(name)) known.set(name, membersOf(source));
      for (const member of members)
        if (!answers(known.get(name)!, member.split("."))) unknown.push(`${id}: internalBinding('${name}').${member}`);
    }
    for (const member of process)
      // Any name may be missing from the environment.
      if (!member.startsWith("env.") && !answers(processMembers, member.split(".")))
        unknown.push(`${id}: process.${member}`);
    for (const option of options) if (!(option in defaults)) unknown.push(`${id}: the option ${option}`);
  }
  if (unknown.length > 0) throw new Error(`js2's bindings say nothing about ${unknown.join(", ")}`);
}

const withoutLoader = (files: readonly LibraryFile[]): LibraryFile[] => files.filter(({ id }) => id !== LOADER_ID);

/** What `process.emitWarning` loads: for a public module that calls it, and for the functions `util` deprecates. */
const WARNINGS = [
  "internal/process/warning",
  "internal/process/task_queues",
  "internal/console/global",
  "events",
  "path",
];

/** By a file of `lib/`: those that ordinary calls of it load at their first use (`util.isDeepStrictEqual`). */
const FIRST_USE: ReadonlyMap<string, readonly string[]> = new Map([
  ["util", ["internal/util/comparisons", ...WARNINGS]],
  ["assert", ["internal/util/comparisons"]],
  // UTF-16, in a Node without ICU.
  ["internal/encoding", ["string_decoder"]],
  ["internal/abort_controller", ["internal/per_context/domexception"]],
  // `process` becomes an emitter when it loads.
  ["internal/process/promises", WARNINGS],
  ["internal/streams/end-of-stream", ["async_hooks"]],
  ["internal/timers", ["internal/perf/utils", "internal/process/task_queues"]],
  // Every error with a code: `path.join(1)`.
  ["internal/errors", ["internal/v8/startup_snapshot"]],
]);

/** Whether the files of a program have the word `name` in their text. */
export type Mentions = (name: string) => boolean;
const mentionsNothing: Mentions = () => false;

/** The files a program with the modules `ids` holds, and the ids `lib/` has no file for. */
function programFiles(
  library: NodeLibrary,
  ids: readonly string[],
  mentions: Mentions,
): ReturnType<NodeLibrary["closure"]> {
  const { files, missing } = library.closure(ids);
  const entered = new Set([...files.map(({ id }) => id), ...missing]);
  const firstUsed = files
    .flatMap(({ id, process, lazyExports }) => [
      ...(FIRST_USE.get(id) ?? []),
      ...(!id.startsWith("internal/") && process.includes("emitWarning") ? WARNINGS : []),
      ...lazyExports.flatMap(({ name, members }) =>
        members.some(mentions) && missingParts(library, name).length === 0 ? [name] : [],
      ),
    ])
    .filter((id) => !entered.has(id));
  if (firstUsed.length > 0) return programFiles(library, [...ids, ...firstUsed], mentions);
  return { files: withoutLoader(files), missing };
}

/** The files a program with the public modules `ids` holds; `runtime/loader.js` stands for Node's loader. */
export function libraryFiles(
  library: NodeLibrary,
  ids: readonly string[],
  mentions: Mentions = mentionsNothing,
): LibraryFile[] {
  const { files, missing } = programFiles(library, ids, mentions);
  if (missing.length > 0) throw new Error(`Node's lib has no module ${missing.join(", ")}`);
  return files;
}

/** What loading the module `id` asks for and js2 lacks: modules, and bindings as `internalBinding('x')`. */
export function missingParts(library: NodeLibrary, id: string): string[] {
  const { files, missing } = programFiles(library, [id], mentionsNothing);
  const bindings = files
    .flatMap((file) => file.bindings.filter(({ lazy }) => !lazy).map(({ name }) => name))
    .filter((name) => bindingSource(name) === undefined);
  return [...missing, ...new Set(bindings.map((name) => `internalBinding('${name}')`))];
}

/**
 * An expression: the function `(gaps, cwd) => require` for the public modules `ids`. What the program asks for beyond
 * the files that load with them, or of a binding js2 lacks, throws and goes to the array `gaps`. An export such as
 * `util.parseArgs`, which loads a module of its own, is there where the program `mentions` it.
 */
export function libraryText(library: NodeLibrary, ids: readonly string[], mentions?: Mentions): string {
  const files = libraryFiles(library, ids, mentions);
  checkMembers(files);
  const names = new Set(files.flatMap((file) => file.primordials));
  const primordials = primordialsText(library.primordialsSource(), names);
  if (primordials.unknown.length > 0)
    throw new Error(`no definition for the primordials ${primordials.unknown.join(", ")}`);
  const [standIns, modules] = [true, false].map((standIn) => files.filter((file) => file.standIn === standIn));
  const bindings = [...new Set(files.flatMap((file) => file.bindings.map(({ name }) => name)))].flatMap((name) => {
    const source = bindingSource(name);
    return source === undefined ? [] : [[name, wrap(BINDING_PARAMETERS, source)] as const];
  });
  return `function (gaps, cwd) {
const primordials = { __proto__: null };
(${wrap("primordials", primordials.text)})(primordials);
return ${own("loader")}({
gaps,
primordials,
cwd,
process: ${wrap(PROCESS_PARAMETERS, runtimeSource("process"))},
bindings: ${table(bindings)},
standIns: ${table(standIns!.map(({ id, text }) => [id, wrap(PART_PARAMETERS, text)]))},
builtins: ${table(modules!.map(({ id, text }) => [id, wrapLibraryFile(text, id)]))},
}, ${JSON.stringify(library.ids())});
}`;
}

/**
 * Whether a program's own files get the module `id` from here: all that it loads is known and there, and it does load.
 * `process` is not among them. The one here is for Node's own modules and has only what those read.
 */
export function provides(library: NodeLibrary, id: string): boolean {
  if (id === "process" || missingParts(library, id).length > 0) return false;
  const text = libraryText(library, [id]);
  try {
    const program = runInNewContext(`(${text})`, { ...OWN_FUNCTIONS });
    (program as (gaps: string[], cwd: string) => (id: string) => unknown)([], "/")(id);
    return true;
  } catch {
    return false;
  }
}
