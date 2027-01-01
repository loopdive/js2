// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Where a program runs for the check of the answers: a realm of Node with what the benchmarks ask their host
// for, the members of the language by the paths that the analysis names them with, and how a run in it ends.
import { createContext, runInContext } from "node:vm";
import { named, type Realm } from "./probes.mts";

/** How a run of code ended. `thrown`: what the code did in place of ending by itself, in the words of a result. */
export interface Ended {
  readonly thrown?: string;
  /** At the time limit, so that only a part of the run was looked at. */
  readonly stopped: boolean;
}

export interface RunRealm extends Pick<Realm, "builtIn" | "toObject"> {
  readonly global: object;
  run(code: string, fileName: string, seconds: number): Ended;
}

const TIMED_OUT = "ERR_SCRIPT_EXECUTION_TIMEOUT";
const REJECTED = "unhandledRejection";

/** Any value can be thrown, also one that has no text. */
function textOf(value: unknown): string {
  try {
    return String(value);
  } catch {
    return named(value);
  }
}

/** What `run` throws, where it throws. */
function thrownBy(run: () => void): { readonly value: unknown } | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return { value: error };
  }
}

/**
 * What `run` gives, and what its promises were rejected with that nothing handles. Node looks at such promises only
 * when the code that runs now is over, and ends the process for one. So it is made to look here, by the function that
 * it calls between two tasks (`process._tickCallback`, for which it has no documented call), while nothing else
 * listens.
 */
function withRejections<Result>(run: () => Result): { readonly result: Result; readonly rejected: readonly unknown[] } {
  const rejected: unknown[] = [];
  const others = process.listeners(REJECTED);
  process.removeAllListeners(REJECTED);
  process.on(REJECTED, (reason) => void rejected.push(reason));
  try {
    return { result: run(), rejected };
  } finally {
    (process as { _tickCallback?: () => void })._tickCallback?.();
    process.removeAllListeners(REJECTED);
    for (const other of others) process.on(REJECTED, other);
  }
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
    global,
    builtIn: (path) => builtIns.get(path),
    toObject: runInContext("Object", context) as (value: unknown) => object,
    run(code, filename, seconds) {
      const { result: thrown, rejected } = withRejections(() =>
        thrownBy(() => runInContext(code, context, { filename, timeout: seconds * 1000 })),
      );
      if ((thrown?.value as { code?: unknown } | undefined)?.code === TIMED_OUT) return { stopped: true };
      if (thrown) return { thrown: `threw ${textOf(thrown.value)}`, stopped: false };
      const left = rejected.length > 0 ? `left a promise rejected with ${textOf(rejected[0])}` : undefined;
      return { thrown: left, stopped: false };
    },
  };
}
