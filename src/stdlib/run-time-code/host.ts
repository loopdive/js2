// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10218) The side of the program: gives QuickJS the texts that only run time knows. The engine starts with the first one.
import { type Keep, Membrane, NO_OBJECT } from "./membrane.js";
import { Prototypes } from "./prototypes.js";
import { type Line, NOW, RUN_IN_FUNCTION, RUN_JOBS, RUN_TEXTS, SCRIPT_SCOPE, START } from "./wire.js";

/** The compiler lowers calls of these: `ENGINE_CALL` of engine-abi.ts and `TEXT_CALLS` of value-bridge-abi.ts. */
function __js2b_engine(_operation: number, number: number): number {
  return number;
}
function __js2b_unit_at(_text: string, index: number): number {
  return index;
}
function __js2b_new_text(_length: number): string {
  return "";
}
function __js2b_put_unit(_text: string, _index: number, _unit: number): void {}

/** `guest.ts` with all it uses, as the text of a function. */
declare const GUEST: string;
/** The built-in classes that the program names, and their names. */
declare const SHARED: readonly { readonly prototype: object }[];
declare const SHARED_NAMES: readonly string[];

/** The operations of engine.c, and an outcome that the last one never has. */
const BEGIN = 0;
const PUT = 1;
const TAKE = 2;
const RUN = 3;
const CALLS_BACK = 2;

const now = Date.now;
const random = Math.random;
const resolved = Promise.resolve();
const then = Promise.prototype.then;
const applyFunction = Reflect.apply;
const RangeErrorClass = RangeError;

let areJobsDue = false;

function runJobs(): void {
  areJobsDue = false;
  membrane.request(RUN_JOBS, NO_OBJECT, []);
}

const line: Line = {
  begin() {
    __js2b_engine(BEGIN, 0);
  },
  put(number) {
    __js2b_engine(PUT, number);
  },
  take: () => __js2b_engine(TAKE, 0),
  putText(text) {
    const { length } = text;
    __js2b_engine(PUT, length);
    for (let i = 0; i < length; i++) __js2b_engine(PUT, __js2b_unit_at(text, i));
  },
  takeText() {
    const length = __js2b_engine(TAKE, 0);
    const text = __js2b_new_text(length);
    for (let i = 0; i < length; i++) __js2b_put_unit(text, i, __js2b_engine(TAKE, 0));
    return text;
  },
  run() {
    const outcome = __js2b_engine(RUN, 0);
    // The engine calls the function itself, as only the finished module shows. This never runs and tells the compiler.
    if (outcome === CALLS_BACK) __js2b_serve();
    if (outcome !== 0) throw new RangeErrorClass("Maximum call stack size exceeded");
  },
  hasJobs: () => false,
  noteJobs() {
    if (areJobsDue) return;
    areJobsDue = true;
    applyFunction(then, resolved, [runJobs]);
  },
};

const keep: Keep = (id, standIn) => ({ id, times: 1, standIn: () => standIn });
const prototypes = new Prototypes(SHARED, () => membrane);
const membrane: Membrane = new Membrane(line, keep, random, prototypes);

/** The engine calls this for each of its requests (`ENGINE_SERVES` of engine-abi.ts). */
function __js2b_serve(): void {
  const operation = line.take();
  if (operation !== NOW) {
    membrane.serve(operation);
    return;
  }
  line.begin();
  line.put(now());
}

let hasStarted = false;
/** The values of the request `SCRIPT_SCOPE`. */
let scriptScope: readonly unknown[] | undefined;

/** The `let`s, `const`s and classes of the program's script, as `runInFunction` gets the variables of a function. */
export function setScriptScope(
  names: readonly string[],
  writable: number,
  get: (place: number) => unknown,
  set: (place: number, value: unknown) => void,
): void {
  scriptScope = [writable, get, set, ...names];
}

function start(): void {
  hasStarted = true;
  line.begin();
  line.putText(GUEST);
  line.run();
  membrane.request(START, NO_OBJECT, [globalThis, console, ...SHARED_NAMES]);
  for (let i = 0; i < SHARED.length; i++) {
    membrane.share(SHARED[i]!);
    membrane.share(SHARED[i]!.prototype);
  }
  if (scriptScope) membrane.request(SCRIPT_SCOPE, NO_OBJECT, scriptScope);
}

/** Gets the engine ready for a text. */
function prepare(): void {
  if (!hasStarted) start();
  prototypes.refreshAll();
}

/** What the built-in `kind`, `%eval%` or a constructor of functions, answers for `texts`. */
export function runTexts(kind: string, texts: readonly unknown[]): unknown {
  prepare();
  return membrane.request(RUN_TEXTS, NO_OBJECT, [kind, ...texts]);
}

/**
 * A direct `eval` of `text` in a function, or at the top level of a script. Its variables are `names`, which `get` and
 * `set` reach by their places. The program may store into the first `writable` ones.
 */
export function runInFunction(
  text: unknown,
  self: unknown,
  isInFunction: boolean,
  isStrict: boolean,
  names: readonly string[],
  writable: number,
  get: (place: number) => unknown,
  set: (place: number, value: unknown) => void,
): unknown {
  if (typeof text !== "string") return text;
  prepare();
  return membrane.request(RUN_IN_FUNCTION, NO_OBJECT, [
    text,
    self,
    isInFunction,
    isStrict,
    writable,
    get,
    set,
    ...names,
  ]);
}
