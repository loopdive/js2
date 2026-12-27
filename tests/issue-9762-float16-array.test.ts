// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9762) Float16Array beside the other TypedArrays, @@species of any constructor for a TypedArray's result, and
// Test262's `$262` on the global object of a second realm.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { agreesWithNode, runPrepared, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";
import { agreesInTwoRealms } from "./helpers/two-realms.js";

const SLOW = 300_000;
const HELPERS = `var out = "";
function thrown(f) { try { return f(); } catch (e) { return e.name; } }
function shown(array) { return Array.from(array, (x) => (Object.is(x, -0) ? "-0" : String(x))).join() + ";"; }
`;
const agree = (rows: Record<string, string>) => {
  for (const [title, body] of Object.entries(rows))
    it(title, () => agreesWithNode(HELPERS + body, true, runnerOptions(), scriptRealmOut), SLOW);
};

describe("#9762 Float16Array", () => {
  agree({
    "rounds what it stores": `
      out += shown(new Float16Array([1.5, 70000, 65519, 65520, -0, NaN, 0.1, 5.96e-8, 2.9e-8, -1e9]));
      out += new Uint8Array(new Float16Array([1, -2, 0.1]).buffer).join();`,
    "finds, sorts and copies its elements": `
      var a = new Float16Array([1.5, 70000, -0, NaN, 0.1, -3]);
      out += [a.indexOf(1.5), a.indexOf(0.1), a.includes(NaN), a.indexOf(NaN), a.indexOf(0)].join();
      out += [a.indexOf(70000), a.indexOf(Infinity), a.includes(15872)].join() + ";";
      out += shown(a.slice(1, 3)) + shown(a.map((x) => x / 3)) + shown(a.sort());
      var c = new Float16Array(4);
      c.set(new Float64Array([1 / 3, 2]), 1);
      out += shown(c) + shown(c.fill(7, 3)) + shown(new Int8Array(c)) + shown(new Float32Array(c));`,
    "is built from a buffer, a list and by its statics": `
      var bytes = new Uint8Array([0, 60, 0, 192, 0, 0]).buffer;
      out += shown(new Float16Array(bytes, 2, 1)) + shown(Float16Array.from([1, 2], (x) => x / 3)) + shown(Float16Array.of(9));
      out += thrown(() => new Float16Array(new ArrayBuffer(3))) + thrown(() => new Float16Array(bytes, 1));
      out += thrown(() => Float16Array(1)) + thrown(() => new Float16Array([1n]));`,
    "has the constructor and prototype of its family": `
      var a = new Float16Array(3);
      out += [Float16Array.name, Float16Array.length, Float16Array.BYTES_PER_ELEMENT, a.byteLength, String(a)].join();
      out += Object.prototype.toString.call(a) + ("Float16Array" in globalThis);
      out += Object.getPrototypeOf(Float16Array) === Object.getPrototypeOf(Int8Array);
      out += new globalThis["Float16" + "Array"](2).length + (class extends Float16Array {}).BYTES_PER_ELEMENT;`,
    "beside the BigInt arrays": `
      for (var C of [Float16Array, BigInt64Array, Uint8ClampedArray]) {
        var a = new C(2);
        out += Object.prototype.toString.call(a) + a.byteLength + typeof a[0];
        out += thrown(() => { a[1] = 300n; return a[1]; }) + thrown(() => { a[1] = 300; return a[1]; });
      }`,
  });
});

// V8 of Node 25 answers -1 for every element.
it(
  "#9762 Float16Array finds its last element",
  async () => {
    const source = `var a = new Float16Array([-3, 1, -3, 0]);
      if (a.lastIndexOf(-3) !== 2 || a.lastIndexOf(-3, 1) !== 0 || a.lastIndexOf(-0) !== 3) throw 1;`;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  SLOW,
);

describe("#9762 @@species of a TypedArray's constructor", () => {
  const species = (value: string) => `
    var a = new Int8Array([1, 2, 3]);
    a.constructor = { [Symbol.species]: ${value} };
    out += thrown(() => { var r = a.slice(1); return Object.prototype.toString.call(r) + r; });
    out += thrown(() => { var r = a.map((x) => x + 1); return Object.prototype.toString.call(r) + r; });`;
  agree({
    "is a TypedArray constructor": species("Uint16Array") + species("Float16Array"),
    "is undefined or null": species("undefined") + species("null"),
    "is no constructor": species("Math.sin") + species(`"no"`),
    "is a constructor of other objects": species("Array") + species("Map") + species("Object"),
    "is a class of the program":
      "class Longer extends Uint8Array { constructor(n) { super(n + 1); } }" + species("Longer"),
    "is not read off a constructor without one": `
      var a = new Int8Array([1, 2, 3]);
      a.constructor = Math.sin;
      out += thrown(() => a.slice(1).join()) + typeof Symbol.species;`,
  });
});

describe("#9762 a second realm", () => {
  it(
    "makes the TypedArray its constructor's name says",
    () =>
      agreesInTwoRealms(`
        var a = new Int8Array([3, 2, 1]);
        a.constructor = { [Symbol.species]: other.Uint16Array };
        out += Object.getPrototypeOf(a.slice(1)) === other.Uint16Array.prototype;
        out += other.Int8Array.prototype.slice.call(new Int8Array([3, 2, 1]), 1);`),
    SLOW,
  );
});

it.each(["standalone", "linear"] as const)(
  "#9762 a Float16Array crosses the exports of a module on %s",
  async (target) => {
    const result = await compile(
      `export function make(n: number) { return new Float16Array([n, 2]); }
      export function sum(x: Float16Array) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i]!; return s; }
      export function same(x: any) { return x; }`,
      { ir: true, target },
    );
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const { make, sum, same } = wrapCompiledExports(result, instance) as Record<string, (value: unknown) => unknown>;
    // An engine without the type gets an array.
    const Type = (globalThis as Record<string, any>).Float16Array ?? Array;
    expect(make!(0.1)).toEqual(Type.from([0.0999755859375, 2]));
    if (Type === Array) return;
    expect(sum!(Type.from([1.5, 2]))).toBe(3.5);
    expect(same!(Type.from([1.5, 2]))).toEqual(Type.from([1.5, 2]));
  },
  SLOW,
);
