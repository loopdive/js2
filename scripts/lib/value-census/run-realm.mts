// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where a program runs for the check of the answers: a realm of Node with what the benchmarks ask their host
// for, and the members of the language by the paths that the analysis names them with.
import { type Context, createContext, runInContext } from "node:vm";
import type { Realm } from "./probes.mts";

export interface RunRealm extends Pick<Realm, "builtIn" | "toObject"> {
  readonly context: Context;
  readonly global: object;
}

/** How deep the members of the language are looked up before the program can change them: `Intl.Collator.prototype.compare`. */
const PATH_LENGTH = 4;

const quiet = (): undefined => undefined;
/** What the bundles of the benchmarks ask their host for. A program of Octane brings its own. */
const host = (): object => ({
  console: { log: quiet, error: quiet, warn: quiet, info: quiet, debug: quiet },
  process: { argv: [], env: {}, stdout: { write: quiet }, stderr: { write: quiet }, exit: quiet },
});

/** The members of the language by their paths, as the analysis names them. */
function builtInsOf(global: object): ReadonlyMap<string, unknown> {
  const at = new Map<string, unknown>();
  const visit = (holder: object, path: string, depth: number): void => {
    for (const name of Object.getOwnPropertyNames(holder)) {
      const has = Object.getOwnPropertyDescriptor(holder, name)!;
      const member: unknown = "value" in has ? has.value : has.get;
      const memberPath = path ? `${path}.${name}` : name;
      if (at.has(memberPath) || member === global) continue;
      at.set(memberPath, member);
      if (depth > 1 && member !== null && (typeof member === "object" || typeof member === "function"))
        visit(member, memberPath, depth - 1);
    }
  };
  visit(global, "", PATH_LENGTH);
  const typedArray: object = Object.getPrototypeOf((global as { Int8Array: object }).Int8Array);
  at.set("%TypedArray%", typedArray);
  visit(typedArray, "%TypedArray%", PATH_LENGTH - 1);
  return at;
}

export function runRealm(): RunRealm {
  // What a promise of the program starts runs before the run is over, and within its time limit.
  const context = createContext(host(), { microtaskMode: "afterEvaluate" });
  const global = runInContext("globalThis", context) as object;
  const builtIns = builtInsOf(global);
  return {
    context,
    global,
    builtIn: (path) => builtIns.get(path),
    toObject: runInContext("Object", context) as (value: unknown) => object,
  };
}
