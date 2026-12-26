// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8551 — `globalThis[name]` on the Prepared path answers the realm's built-in for every name the realm models, aborts
// for a global it has without a value for it, and is `undefined` for a name it lacks, as a bare read is. A write
// that would replace such a built-in aborts, since the bare name keeps reading the realm's.
// Each program compiles once; every case runs in an instance of its own and is compared with node in a fresh realm.
import { runInThisContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { sourceComputedGlobalReads } from "../src/shared/intrinsic-prototype-writes.js";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const SLOW = 300_000;
const ABORT = "unmodelled:%GlobalObject%";
/** Globals of the standard that the realm models and node 22 lacks. */
const NEWER_THAN_NODE_22 = ["SuppressedError", "DisposableStack", "Float16Array"];
const MODELLED = [
  ...["Object", "Function", "Boolean", "Number", "String", "Symbol", "BigInt", "Array", "Date", "RegExp", "Proxy"],
  ...["Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError", "AggregateError"],
  ...NEWER_THAN_NODE_22,
  ...["Map", "Set", "WeakMap", "WeakSet", "Promise", "ArrayBuffer", "DataView", "Int8Array", "Uint8Array"],
  ...["Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array"],
  ...["BigInt64Array", "BigUint64Array", "WeakRef", "FinalizationRegistry"],
  ...["SharedArrayBuffer", "Math", "JSON", "Reflect", "Intl", "Atomics", "Iterator", "globalThis", "parseInt", "eval"],
  "console",
];

/**
 * Compiles the ES module `source`; the answer runs its `answer(index)` in a fresh instance: a number, or the trap. An
 * untyped parameter is not exported, so `next` counts the index up. Beside a write of a computed global, `Number(…)` is
 * no number to the compiler, and `run` no function export.
 */
async function moduleRunner(source: string): Promise<(index: number) => number | string> {
  const entry = `${source}
let at = 0;
export function next() { at = at + 1; return at; }
export function run() { return +answer(at); }`;
  const result = await compileMultiAfterRpc({ "entry.js": entry }, "entry.js", {
    ...preparedOptions(),
    skipSemanticDiagnostics: true,
  });
  expect(result.errors.filter(({ severity }) => severity !== "warning").map(({ message }) => message)).toEqual([]);
  const module = new WebAssembly.Module(result.binary);
  return (index) => {
    try {
      const { exports } = new WebAssembly.Instance(module, {});
      const { __module_init: init, next, run } = exports as Record<string, () => number>;
      init?.();
      for (let count = 0; count < index; count++) next!();
      return run!();
    } catch (error) {
      return (error as Error).stack!.includes(ABORT) ? ABORT : String((error as Error).stack);
    }
  };
}

/** node's answer of `cases[index]` in the global realm: `body` reads `name`. */
const inNode = (body: string, name: string): number =>
  Number(runInThisContext(`((k) => { "use strict"; ${body} })`)(name));

describe("#8551 a computed read of the global object", () => {
  it(
    "answers each modelled built-in, starts the program, misses only what is no global",
    async () => {
      const misses = ["map", "Mapp", " Map", "", "0", "foo"];
      const inherited = ["constructor", "hasOwnProperty", "toString"];
      // What a bare read of the name finds in a realm without a host, or of an earlier edition. `Temporal` is no row
      // here: its library is most of a minutes-long compile, and tests of its own (#9729) read it.
      const lacking = ["process", "window"];
      const names = [...MODELLED, ...misses, ...inherited, ...lacking];
      const run = await moduleRunner(`const first = globalThis["Ma" + "p"];
const values = [${MODELLED.join()}];
const names = ${JSON.stringify(names)};
const read = (k) => globalThis[k];
function answer(index) {
  if (index === names.length) return first === Map && first.name === "Map" && first.prototype === Map.prototype ? 1 : 0;
  const value = read(names[index]);
  if (value === undefined) return 0;
  if (index < values.length) return value === values[index] ? 1 : 2;
  return value === Object.prototype[names[index]] ? 1 : 2;
}`);
      expect(run(names.length)).toBe(1);
      for (const [index, name] of names.entries()) {
        const node = NEWER_THAN_NODE_22.includes(name)
          ? 1
          : inNode("return globalThis[k] === undefined ? 0 : 1;", name);
        expect(run(index), name).toBe(lacking.includes(name) ? 0 : node);
      }
    },
    SLOW,
  );

  it(
    "aborts for a write, define or delete of a built-in it holds, through an alias too; a new name is written",
    async () => {
      const run = await moduleRunner(`var own = 1; const list = [0]; list.push(own);
const read = (k) => globalThis[k];
function answer(index) {
  const k = "M" + "ap";
  if (index === 0) globalThis[k] = 5;
  if (index === 1) delete globalThis[k];
  if (index === 2) Object.defineProperty(globalThis, k, { value: 5 });
  if (index === 3) read("globalThis")[k] = 5;
  if (index === 4) { globalThis[k + "!"] = 5; globalThis["pro" + "cess"] = 1; return read("Map!") + read("process"); }
  if (index === 5) return read("own") === undefined ? 1 : 0;
  if (index === 6) return globalThis["n" + "o"] === undefined && undefined !== read("Date") ? 1 : 0;
  if (index === 7) return read("Number")("12") + read("Math").max(3, 4) + read("JSON").parse('{"a":3}').a;
  if (index === 8) return new (read("Uint8Array"))(5).length + read("globalThis").Math.min(1, 2);
  if (index === 9) {
    const cells = new (read("Int32Array"))(2);
    return read("Atomics").add(cells, 1, 5) + read("Atomics").load(cells, 1);
  }
  return 0;
}`);
      expect([0, 1, 2, 3].map(run)).toEqual([ABORT, ABORT, ABORT, ABORT]);
      expect([4, 5, 6, 7, 8, 9].map(run)).toEqual([6, 1, 1, 19, 6, 5]);
    },
    SLOW,
  );

  it(
    "reads a Script's own properties",
    async () => {
      await agreesWithNode(
        `var own = 7; var out = ""; var list = [0]; list.push(1); function read(k) { return globalThis[k]; }
out += read("own"); own = 8; out += read("own"); out += read("owner"); out += read("Set") === Set;`,
        true,
        runnerOptions(),
        freshRealmOut,
      );
    },
    SLOW,
  );

  it(
    "compiles beside a guarded call of a host's global, which only a write of the program could create",
    async () => {
      await agreesWithNode(
        `var out = ""; var list = [0]; list.push(1); function read(k) { return globalThis[k]; }
if (typeof alert === "function") alert(1); else out += "none";
out += read("S" + "et") === Set;`,
        true,
        runnerOptions(),
        freshRealmOut,
      );
    },
    SLOW,
  );

  it(
    "aborts where the Script declares a global's name",
    async () => {
      const conflict = `function Map() {} var list = [0]; list.push(1); var k = "S" + "et"; globalThis[k];`;
      expect(await abortsAtRunTime(conflict, runnerOptions())).toContain(ABORT);
    },
    SLOW,
  );

  it("counts no key that spells a name of the program's own", () => {
    const reads = (source: string) =>
      sourceComputedGlobalReads(ts.createSourceFile("a.js", source, ts.ScriptTarget.Latest, true)).length;
    expect(
      reads(`const S = "__app__", T = Symbol.for("x.y"), U = Symbol(); const V = (3);
globalThis[S]; globalThis[T]; globalThis[U]; globalThis[V]; globalThis[Symbol.iterator]; globalThis["Map"];`),
    ).toBe(0);
    expect(
      reads(`const S = "Map", R = f(); let T = "__app__"; const U = "own"; function g(U) { globalThis[U]; }
globalThis[S]; globalThis[R]; globalThis[T]; globalThis[Symbol];`),
    ).toBe(5);
  });

  it(
    "leaves a parameter named globalThis alone",
    async () => {
      const run = await moduleRunner(`const read = (globalThis, k) => globalThis[k];
function answer() { return read({ Map: 4 }, "Map"); }`);
      expect(run(0)).toBe(4);
    },
    SLOW,
  );

  it(
    "a write to a built-in's own member through the read value is seen by the bare name",
    async () => {
      const run = await moduleRunner(`const O = globalThis["Obj" + "ect"]; const A = globalThis["Arr" + "ay"];
O.keys = function () { return 7; }; A.prototype.push = function () { return 99; };
function answer() { return Object.keys({ a: 1 }) + [1].push(2); }`);
      expect(run(0)).toBe(106);
    },
    SLOW,
  );
});
