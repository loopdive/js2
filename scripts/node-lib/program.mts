// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the build asks about Node's modules before it puts one in a program (`src/node-library/library-text.ts`). */
import { runInNewContext } from "node:vm";

import type { LibraryFile, LibraryFiles } from "../../src/node-library/library-file.ts";
import {
  bindingSource,
  libraryFiles,
  libraryText,
  missingParts,
  PART_PARAMETERS,
} from "../../src/node-library/library-text.ts";

/**
 * js2's own functions that its part of Node calls (`private-entries.ts`), for a run of the program in Node, which only
 * loads it: no value has an internal slot, and no job waits.
 */
const OWN_FUNCTIONS = {
  __js2wasm_has_slot: (): boolean => false,
  __js2wasm_run_jobs: (): void => {},
  __js2wasm_slot: (): undefined => undefined,
};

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
export function checkMembers(library: LibraryFiles, files: readonly LibraryFile[]): void {
  const known = new Map<string, Record<string, unknown>>();
  const defaults = (membersOf(bindingSource(library, "options")!).getCLIOptionsValues as () => object)();
  const processMembers = membersOf(library.runtime("process")!);
  const unknown: string[] = [];
  for (const { id, bindings, options, process } of files) {
    for (const { name, members } of bindings) {
      const source = bindingSource(library, name);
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

/** The members of the module `id` that can be read, from loading it here; undefined where it does not load. */
export function moduleMembers(library: LibraryFiles, id: string): string[] | undefined {
  try {
    const program = runInNewContext(`(${libraryText(library, [id])})`, { ...OWN_FUNCTIONS });
    const module = (program as (gaps: string[], cwd: string) => (id: string) => object)([], "/")(id);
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

/**
 * Whether a program's own files get the module `id` from here: all that it loads is known and there, and it does load.
 * `process` is not among them. The one here is for Node's own modules and has only what those read.
 */
export function provides(library: LibraryFiles, id: string): boolean {
  if (id === "process" || missingParts(library, id).length > 0) return false;
  checkMembers(library, libraryFiles(library, [id]));
  return moduleMembers(library, id) !== undefined;
}
