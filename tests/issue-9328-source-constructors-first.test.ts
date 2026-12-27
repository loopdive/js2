// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9328 — `new` of a value constructs a function of the program before it looks at the realm's constructors.
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import * as emitter from "../src/emit/binary.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const SOURCE = `
function Pair(a, b) { this.a = a; this.b = b; }
Pair.prototype.sum = function () { return this.a + this.b; };
function Bare(a) { this.a = a; }
Bare.prototype = 3;
function Named(a) { this.a = a; }
Named.prototype = null;
const replaces = (value) => function (a) { this.a = a; return value; };
class Point { constructor(a, b) { this.a = a + b; } }
class Derived extends Point { constructor(a, b) { super(a, b); this.b = b; } }
const handler = { construct(target, args) { return { a: args.length }; } };
const make = (C, a, b) => { try { return new C(a, b); } catch (e) { return { a: e.name }; } };
const kind = (o) => Object.getPrototypeOf(o) === Object.prototype;
function answer() {
  const own = [1, "s", true, null, undefined, Symbol.iterator, { a: "object" }, [7, 8], function () {}].map((value) => {
    const o = make(replaces(value), "kept", 0);
    return typeof o + "," + o.a + "," + o.length;
  });
  const others = [Pair, Bare, Named, Point, Derived, Pair.bind(null, 5), new Proxy(Pair, handler), new Proxy(Pair, {}),
    Array, Date, String, Object, Map, Symbol, Math.max, () => 1, 5, undefined, {}].map((C) => {
    const o = make(C, 2, 3);
    return typeof o + "," + o.a + "," + o.b + "," + kind(o) + "," + (o instanceof Pair) + "," + o.length;
  });
  const numbers = make(Float64Array, [1.5, 2.5], 0);
  return own.join(";") + "|" + others.join(";") + "|" + new Pair(4, 5).sum() + numbers[1] + make(Date, 2020, 5).getMonth();
}`;

it("answers as node for every kind of callee and result", async () => {
  const expected = runInNewContext(`${SOURCE}\nanswer();`) as string;
  const right = `export function run(n) { return answer() === ${JSON.stringify(expected)} ? 1 : 0; }`;
  const program = typedEntryProgram(`${SOURCE}\n${right}`, [{ name: "run", arity: 1 }], "main.mjs");
  const emission = vi.spyOn(emitter, "emitBinary");
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary));
  (exports.__module_init as (() => void) | undefined)?.();
  expect((exports.run as (n: number) => number)(1)).toBe(1);
  // The shared function keeps to a source function: every other callee, with its many locals, has its own.
  const { functions } = lastEmitted(emission)!;
  const locals = (name: string) => functions.find((fn) => fn.name === name)!.locals.length;
  expect(locals("__construct:2")).toBeLessThan(locals("__construct_other:2"));
}, 120_000);
