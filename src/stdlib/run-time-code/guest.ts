// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) The side of QuickJS: runs the texts of the program. Its global object has the built-ins only, all other globals
// are the program's (quickjs.patch).
import { type Keep, Membrane, NO_OBJECT, type Received } from "./membrane.js";
import { type Line, RANDOM, RUN_IN_FUNCTION, RUN_JOBS, RUN_TEXTS, START } from "./wire.js";

/** What engine.c provides. */
interface Engine extends Omit<Line, "hasJobs" | "noteJobs"> {
  /** Whether a job waits, after those that wait have run if it `runs` them. */
  jobs(runs: boolean): boolean;
  setGlobal(object: object): void;
  /** Functions found in a `with` object that is marked are called without a `this`. */
  markScope(object: object): void;
}

const realm: any = globalThis;
const KEY_TRAPS = ["get", "set", "has", "deleteProperty", "getOwnPropertyDescriptor", "defineProperty"] as const;
// biome-ignore lint/security/noGlobalEval: running the program's texts is what this module is for.
const evaluate = eval;
const own = {
  "%Function%": Function,
  "%GeneratorFunction%": Object.getPrototypeOf(function* () {}).constructor,
  "%AsyncFunction%": Object.getPrototypeOf(async () => {}).constructor,
  "%AsyncGeneratorFunction%": Object.getPrototypeOf(async function* () {}).constructor,
};

/**
 * Of code with the `with` statement, which no module may have. The names are in the way of no program. A strict function
 * gets a copy of the arguments, a sloppy one's text finds the very object in the scope.
 */
const [inSloppyFunction, inStrictFunction] = [
  "(() => eval(__js2_text))()",
  '(function () { "use strict"; return eval(__js2_text); }).apply(this, __js2_arguments)',
].map((run) => Function("__js2_scope", "__js2_text", "__js2_arguments", `with (__js2_scope) return ${run};`)) as [
  Function,
  Function,
];

/** The variables that `text` declares there are the global object's. */
function atTopLevel(scope: object, text: string): unknown {
  Object.assign(realm, { __js2_scope: scope, __js2_text: text });
  return evaluate("with (__js2_scope) eval(__js2_text)");
}

export function guest(engine: Engine): () => void {
  const unused = new FinalizationRegistry<Received>((entry) => membrane.forget(entry));
  const keep: Keep = (id, standIn) => {
    const weak = new WeakRef(standIn);
    const entry = { id, times: 1, standIn: () => weak.deref() };
    unused.register(standIn, entry);
    return entry;
  };
  const line = Object.assign(engine, { hasJobs: () => engine.jobs(false), noteJobs() {} });

  /**
   * Makes the program's global object the engine's, but for the built-ins: those are the engine's own, since the program
   * has only the ones that it uses. The objects of the `shared` classes are of the same class on both sides.
   */
  const start = (program: object, console: object, ...shared: string[]): void => {
    realm.console = console;
    for (const name of shared) {
      membrane.share(realm[name]);
      membrane.share(realm[name].prototype);
    }
    // The one built-in that the engine lacks: it has no threads.
    const builtIns = new Set([...Reflect.ownKeys(realm), "Atomics"]);
    const withBuiltIns = (handler: any): object => {
      for (const trap of KEY_TRAPS) {
        const ofProgram = handler[trap].bind(handler);
        handler[trap] = (target: object, key: PropertyKey, ...rest: unknown[]) =>
          (builtIns.has(key as string) ? (Reflect[trap] as Function) : ofProgram)(target, key, ...rest);
      }
      const { ownKeys } = handler;
      handler.ownKeys = () => [...new Set([...builtIns, ...ownKeys.call(handler)])];
      return new Proxy(realm, handler);
    };
    realm.globalThis = membrane.replaceStandIn(program, withBuiltIns);
    engine.setGlobal(realm.globalThis);
  };

  /** The variables that the function has around the call: the program reads and writes them by their places in `names`. */
  const scopeOf = (names: readonly string[], writable: number, get: Function, set: Function): any => {
    const places = new Map(names.map((name, place) => [name as string | symbol, place]));
    const scope: object = new Proxy(
      {},
      {
        has: (_, name) => places.has(name),
        get: (_, name) => (places.has(name) ? get(places.get(name)) : undefined),
        set: (_, name, value) => {
          const place = places.get(name)!;
          if (place >= writable) throw new TypeError(`Assignment to constant variable '${String(name)}'`);
          set(place, value);
          return true;
        },
      },
    );
    engine.markScope(scope);
    return scope;
  };

  const answers: Record<number, (...values: any[]) => unknown> = {
    [START]: start,
    [RUN_TEXTS]: (kind: keyof typeof own | "%eval%", ...texts: string[]) =>
      kind === "%eval%" ? evaluate(texts[0]!) : own[kind](...texts),
    [RUN_IN_FUNCTION]: (text, self, isInFunction, isStrict, writable, get, set, ...names) => {
      const scope = scopeOf(names, writable, get, set);
      if (isStrict) return inStrictFunction.call(self, scope, text, names.includes("arguments") ? scope.arguments : []);
      return isInFunction ? inSloppyFunction.call(self, scope, text) : atTopLevel(scope, text);
    },
    [RUN_JOBS]: () => void engine.jobs(true),
  };
  const membrane: Membrane = new Membrane(line, keep, (operation, values) => answers[operation]!(...values));
  Math.random = () => membrane.request(RANDOM, NO_OBJECT, []) as number;
  return () => membrane.serve(line.take());
}
