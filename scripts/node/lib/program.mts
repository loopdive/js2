// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the build asks about Node's modules before it puts one in a program (`src/node/library/library-text.ts`). */
import { runInNewContext } from "node:vm";
import { OUTPUT_MODULE } from "./output.mts";

import type { LibraryFile, LibraryFiles } from "../../../src/node/library/library-file.ts";
import {
  bindingSource,
  libraryFiles,
  libraryText,
  wholeModules,
  missingParts,
  PART_PARAMETERS,
} from "../../../src/node/library/library-text.ts";

/**
 * js2's own functions that its part of Node calls (`private-entries.ts`), for a run of the program in Node, which only
 * loads it: no value has an internal slot, no job waits, no frame is set, and nobody hears of a rejection.
 */
const OWN_FUNCTIONS = {
  __js2wasm_async_context: (): undefined => undefined,
  __js2wasm_has_slot: (): boolean => false,
  __js2wasm_promise_hooks: (): void => {},
  __js2wasm_run_jobs: (): void => {},
  __js2wasm_slot: (): undefined => undefined,
  __js2wasm_track_rejections: (): void => {},
};

const members = new WeakMap<LibraryFiles, Map<string, Record<string, unknown>>>();

/** The members of js2's part of Node `runtime/<name>.js`, from running it here, once for each library. */
function membersOf(library: LibraryFiles, name: string): Record<string, unknown> {
  let known = members.get(library);
  if (!known) members.set(library, (known = new Map()));
  let answer = known.get(name);
  if (!answer) known.set(name, (answer = load(library, name)));
  return answer;
}

function load(library: LibraryFiles, name: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  const absent = (object: object, names: readonly string[]): void => {
    for (const member of names) Object.defineProperty(object, member, { value: undefined });
  };
  // A binding may ask for another one when it loads.
  const internalBinding = (other: string): object => membersOf(library, `bindings/${other}`);
  const hasBinding = (other: string): boolean => bindingSource(library, other) !== undefined;
  const requireBuiltin = { library: { internalBinding, hasBinding, process: { cwd: () => "/" }, fileMask: 0 } };
  new Function(...PART_PARAMETERS.split(", "), library.runtime(name)!)(module, absent, absent, requireBuiltin);
  return module.exports;
}

/** Whether `object` has the member at `path`, or declares one on the way absent. */
function answers(object: object, [name, ...rest]: readonly string[]): boolean {
  if (!(name! in object)) return false;
  // A getter may ask for a module, which is not there yet.
  if (rest.length === 0 || Object.getOwnPropertyDescriptor(object, name!)?.get) return true;
  const value = Reflect.get(object, name!) as unknown;
  return value === undefined || answers(Object(value) as object, rest);
}

// Inspect Node's actual Writable instance only for reads the initial process object cannot answer.
const inspectedOutputs = new WeakMap<LibraryFiles, object>();
function outputMembers(library: LibraryFiles) {
  let stream = inspectedOutputs.get(library);
  if (!stream) {
    const Stream = loadForInspection(library, OUTPUT_MODULE) as new (fd: number, options: object) => object;
    stream = new Stream(1, { autoClose: false });
    inspectedOutputs.set(library, stream);
  }
  return stream;
}

/** The members of `process` that `file` reads and js2's neither has nor declares absent. */
export function unknownOfProcess(library: LibraryFiles, file: Pick<LibraryFile, "process">, streams = false): string[] {
  const members = membersOf(library, "process");
  // Any name may be missing from the environment.
  return file.process.filter((member) => {
    const path = member.split(".");
    if (member.startsWith("env.") || answers(members, path)) return false;
    return (
      !streams || (path[0] !== "stdout" && path[0] !== "stderr") || !answers(outputMembers(library), path.slice(1))
    );
  });
}

/**
 * Throws where one of `files` reads a member that js2's binding or `process` neither has nor declares absent, or an
 * option without a default: at run time it would read `undefined` and go on.
 */
export function checkMembers(library: LibraryFiles, files: readonly LibraryFile[]): void {
  const defaults = (membersOf(library, "bindings/options").getCLIOptionsValues as () => object)();
  const unknown: string[] = [];
  for (const file of files) {
    const { id, bindings, options } = file;
    for (const { name, members } of bindings) {
      if (bindingSource(library, name) === undefined) continue;
      const own = membersOf(library, `bindings/${name}`);
      for (const member of members)
        if (!answers(own, member.split("."))) unknown.push(`${id}: internalBinding('${name}').${member}`);
    }
    if (file.process.length > 0)
      unknown.push(...unknownOfProcess(library, file).map((member) => `${id}: process.${member}`));
    for (const option of options) if (!(option in defaults)) unknown.push(`${id}: the option ${option}`);
  }
  if (unknown.length > 0) throw new Error(`js2's bindings say nothing about ${unknown.join(", ")}`);
}

/** Load the same library text as the build and keep any missing operations visible to the caller. */
export function loadForInspection(library: LibraryFiles, id: string, gaps: string[] = []): object {
  const program = runInNewContext(`(${libraryText(library, wholeModules([id]), () => true)})`, { ...OWN_FUNCTIONS });
  return (program as (gaps: string[], cwd: string) => (id: string) => object)(gaps, "/")(id);
}

/** The members of the module `id` that can be read, from loading it here; undefined where it does not load. */
export function moduleMembers(library: LibraryFiles, id: string): string[] | undefined {
  try {
    const module = loadForInspection(library, id);
    return Object.keys(module).filter((name) => {
      try {
        Reflect.get(module, name);
        return true;
      } catch {
        // A getter for a module the program does not have.
        return false;
      }
    });
  } catch {
    return undefined;
  }
}

const provided = new WeakMap<LibraryFiles, Map<string, readonly string[] | undefined>>();

/**
 * Whether a program's own files get the module `id` from here: all that it loads is known and there, and it does load.
 */
export function providedMembers(library: LibraryFiles, id: string): readonly string[] | undefined {
  let known = provided.get(library);
  if (!known) provided.set(library, (known = new Map()));
  if (known.has(id)) return known.get(id);
  const isComplete = missingParts(library, id).length === 0;
  if (isComplete) checkMembers(library, libraryFiles(library, [id]));
  const answer = isComplete ? moduleMembers(library, id) : undefined;
  known.set(id, answer);
  return answer;
}

export const provides = (library: LibraryFiles, id: string): boolean => providedMembers(library, id) !== undefined;
