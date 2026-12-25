// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9036 — the operations on an array index answer a realm TypedArray from its elements, without the index's text.
// The rows send every kind of TypedArray, value and Number through one untyped site each, and compare with node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ";"; }
function attempt(f, a, b, c) { try { put(f(a, b, c)); } catch (e) { put(e instanceof TypeError ? "TypeError" : e); } }
function read(o, i) { return o[+i]; }
function write(o, i, v) { o[+i] = v; return o[+i]; }
function strictWrite(o, i, v) { "use strict"; o[+i] = v; return o[+i]; }
function has(o, i) { return +i in o; }
function remove(o, i) { return delete o[+i]; }
var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
var places = [0, -0, 1, 2, 3, -1, 1.5, NaN, Infinity, 2147483647, 2147483648, 4294967295, 4294967296, 9007199254740991, 1e21];
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "every kind at every place",
    `for (var k = 0; k < kinds.length; k++) {
  var list = new kinds[k](3);
  for (var i = 0; i < places.length; i++) { attempt(write, list, places[i], 200.7 + i); attempt(has, list, places[i]); }
  for (i = 0; i < places.length; i++) attempt(read, list, places[i]);
  put(list.length);
}`,
  ],
  [
    "views of one buffer, with an offset and a length",
    `var bytes = new ArrayBuffer(32), all = new Uint8Array(bytes);
for (var i = 0; i < 32; i++) write(all, i, i * 37);
for (var k = 0; k < kinds.length; k++) {
  var view = new kinds[k](bytes, 8, 2);
  for (i = -1; i < 4; i++) put(read(view, i));
  write(view, 1, -1.5); write(view, 2, 77); put(read(all, 9)); put(read(all, 24));
}`,
  ],
  [
    "a value that is no Number is converted once, before the element is looked for",
    `var list = new Int16Array(2), log = 0, odd = { valueOf: function () { log++; return 65541; } };
var values = ["12", "x", true, null, undefined, odd, [3], 70000, NaN, -Infinity];
for (var i = 0; i < values.length; i++) { attempt(write, list, 0, values[i]); attempt(strictWrite, list, 5, values[i]); }
put(log); attempt(write, list, 0, Symbol.iterator); put(read(list, 0));`,
  ],
  [
    "deletes, properties beside the elements and a prototype with an index",
    `var list = new Float64Array(2); list.name = "n"; put(list.name); attempt(remove, list, 0); attempt(remove, list, 2);
put(read(list, 0)); Object.prototype[1] = "one"; Object.prototype[5] = "five";
put(read(list, 1)); put(read(list, 5)); put(has(list, 5)); put(read({}, 5)); put(read([7], 5)); put(read([7], 0));
put(read(function () {}, 5)); delete Object.prototype[1]; delete Object.prototype[5];`,
  ],
  [
    "one site for typed arrays and every other value",
    `var values = [new Uint8Array([9, 8]), [1, 2], { 0: "a", 1: "b" }, "text", function () {}, new String("s"), null, undefined];
for (var turn = 0; turn < 2; turn++) for (var i = 0; i < values.length; i++) { attempt(read, values[i], 0); attempt(read, values[i], 1); }
for (i = 0; i < 3; i++) attempt(write, values[i], 1, 4.5);`,
  ],
];

const BIGINTS = `var big = new BigInt64Array(2), small = new Uint8Array(1);
put(write(big, 0, 5n)); put(write(big, 1, 2n ** 63n)); put(write(big, 2, 1n)); put(read(big, 7)); put(has(big, 1)); put(has(big, 2));
attempt(write, big, 0, 1); attempt(write, small, 0, 1n); put(write(big, 0, "12")); put(write(small, 0, 300));`;

const RESIZABLE = `var buffer = new ArrayBuffer(4, { maxByteLength: 16 }), all = new Uint16Array(buffer), two = new Uint8Array(buffer, 2, 2);
function look() { for (var i = 0; i < 9; i++) { put(read(all, i)); put(has(two, i)); } }
write(all, 1, 513); look(); buffer.resize(12); write(all, 5, 9); look(); buffer.resize(3); look();
put(write(two, 0, 4)); buffer.resize(0); look(); buffer.resize(16); look();`;

const optionsOf = (backend: "wasmgc" | "linear") => ({ ...runnerOptions(), ...laneOptions(backend) });

describe.each(["wasmgc", "linear"] as const)("#9036 elements of typed arrays by index on %s", (backend) => {
  it.each([...ROWS, ["BigInt arrays", BIGINTS], ["views of a buffer that changes its size", RESIZABLE]] as const)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, optionsOf(backend), freshRealmOut);
    },
    SLOW,
  );
});

describe("#9036 the code of the operations", () => {
  it(
    "the element is read before an index becomes its text",
    async () => {
      const source = `${PRELUDE}put(read(new Uint8Array(2), 1)); put(write([1], 0, 2));`;
      const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const names = watFunctionNames(result.wat!);
      for (const [operation, element] of [
        ["get", "typed-array-element-get"],
        ["set", "typed-array-set"],
      ]) {
        const body = watFunction(result.wat!, names.find((name) => name.endsWith(`js.object.${operation}-index`))!);
        const calls = [...body.matchAll(/\bcall (\d+)/g)].map((call) => names[Number(call[1])]!);
        const [direct, text] = [element!, "number-index-key"].map((name) =>
          calls.findIndex((call) => call.endsWith(name)),
        );
        expect(direct).toBeGreaterThanOrEqual(0);
        expect(text).toBeGreaterThan(direct!);
      }
    },
    SLOW,
  );
});
