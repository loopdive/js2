// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9490: indexOf, lastIndexOf and includes of a typed array look for a Number among its bytes. The programs ask for
// every kind of value in every kind of array and compare with node.
import { describe, expect, it } from "vitest";
import { find } from "../src/runtime/wasmgc/values/sequence-scans.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { BACKENDS, type Backend, I32, nullable, outcome, run } from "./helpers/neutral-programs.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PRELUDE = `var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ";"; }
function ask(a, v, from) {
  try {
    if (from === undefined) { put(a.indexOf(v)); put(a.lastIndexOf(v)); put(a.includes(v)); }
    put(a.indexOf(v, from)); put(a.lastIndexOf(v, from)); put(a.includes(v, from));
  } catch (e) { put(e.name); }
}
var KINDS = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
`;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "every kind of value in every kind of array",
    `var held = [0, -0, 1, -1, 1.5, 127, 128, 255, 256, 32767, 32768, 65535, 65536, 2147483647, 2147483648, 4294967295, 0.1, NaN, Infinity, 1];
var asked = held.concat([-128, -32768, -2147483648, 4294967296, -255, 257, 1e300, -Infinity, 5e-324, 0.10000000149011612, 9007199254740992,
  undefined, null, "1", "", true, false, {}, [1]]);
for (var k = 0; k < KINDS.length; k++) { var a = new KINDS[k](held); for (var i = 0; i < asked.length; i++) ask(a, asked[i]); }`,
  ],
  [
    "places to start at",
    `var places = [0, -0, 1, 2, 5, 6, 7, 100, -1, -2, -6, -7, -100, 1.9, -1.9, NaN, Infinity, -Infinity, 4294967296, -4294967296, 4294967297, 1e300, "2", null,
  { valueOf: function () { out += "asked;"; return 3; } }, { valueOf: function () { throw new RangeError(); } }];
for (var k = 0; k < KINDS.length; k++) for (var i = 0; i < places.length; i++) {
  var a = new KINDS[k]([7, 1, 7, 2, 1, 7, 3]); ask(a, 7, places[i]); ask(a, 3, places[i]); ask(a, 9, places[i]); ask(new KINDS[k](0), 7, places[i]);
}`,
  ],
  [
    "each place of arrays of up to 40 elements, and what stands around a view",
    `for (var k = 0; k < KINDS.length; k++) for (var n = 1; n <= 40; n += k === 1 ? 1 : 13) {
  var whole = new KINDS[k](n + 4).fill(5), a = whole.subarray(3, n + 3); a.fill(0);
  var found = 0; put(a.indexOf(5)); put(a.lastIndexOf(5)); put(a.includes(5));
  for (var i = 0; i < n; i++) {
    a[i] = 9; found += a.indexOf(9) === i && a.lastIndexOf(9) === i && a.includes(9) && a.indexOf(9, i) === i && a.indexOf(9, i + 1) === -1 && a.lastIndexOf(9, i) === i ? 1 : 0;
    if (i > 0) { a[0] = 9; found += a.indexOf(9) === 0 && a.lastIndexOf(9) === i && a.indexOf(9, 1) === i ? 1 : 0; a[0] = 0; }
    a[i] = 0;
  }
  put(found);
}`,
  ],
  [
    "NaN of every form, and both zeros",
    `var bits = new Uint32Array([0x7fc00000, 0xffc00001, 0x7f800001, 0x80000000, 0]), floats = new Float32Array(bits.buffer);
ask(floats, NaN); ask(floats, 0); ask(floats, -0);
var wide = new Uint32Array([1, 0xfff80000, 0, 0x80000000, 0, 0]), doubles = new Float64Array(wide.buffer);
ask(doubles, NaN); ask(doubles, 0); ask(doubles, -0); ask(doubles, undefined);`,
  ],
  [
    "a buffer that the start detaches, shrinks or lets grow",
    `function during(length, max, change, a) {
  var buffer = new ArrayBuffer(length, max ? { maxByteLength: max } : undefined), view = new Uint8Array(buffer).fill(4);
  var from = function (v) { return { valueOf: function () { change(buffer); return v; } }; };
  try { put(view[a](4, from(a === "lastIndexOf" ? 30 : 2))); } catch (e) { put(e.name); }
  buffer = new ArrayBuffer(length, max ? { maxByteLength: max } : undefined); view = new Uint8Array(buffer).fill(4);
  try { put(view[a](0, from(a === "lastIndexOf" ? 30 : 2))); } catch (e) { put(e.name); }
  buffer = new ArrayBuffer(length, max ? { maxByteLength: max } : undefined); view = new Uint8Array(buffer).fill(4);
  try { put(view[a](0, from(25))); } catch (e) { put(e.name); }
  try { put(view[a](undefined, 0)); } catch (e) { put(e.name); }
}
["indexOf", "lastIndexOf", "includes"].forEach(function (a) {
  during(20, 0, function (b) { b.transfer(); }, a);
  during(20, 40, function (b) { b.resize(1); }, a); during(20, 40, function (b) { b.resize(5); }, a);
  during(20, 40, function (b) { b.resize(0); }, a); during(20, 40, function (b) { b.resize(40); }, a);
});`,
  ],
  [
    "arrays of BigInts, and receivers that are no typed arrays",
    `var big = new BigInt64Array([1n, -2n, 1n]); ask(big, 1); ask(big, 1n); ask(big, NaN); ask(big, undefined); ask(new BigUint64Array([1n]), 0);
ask(new Uint8Array([1]), 1n); var all = Object.getPrototypeOf(Uint8Array.prototype);
[[1], { length: 1, 0: 1 }, "1", undefined].forEach(function (o) { try { put(all.indexOf.call(o, 1)); } catch (e) { put(e.name); } });
put(Array.prototype.indexOf.call(new Uint8Array([3, 1]), 1)); put([3, NaN, 1].includes(NaN)); put([3, NaN].indexOf(NaN)); put([1, 2, 1].lastIndexOf(1));`,
  ],
  [
    "no search element, and methods that are values",
    `var a = new Float64Array([NaN, 0]); put(a.indexOf()); put(a.lastIndexOf()); put(a.includes());
var f = a.includes, g = a.indexOf; put(f.call(a, NaN)); put(g.apply(a, [0, -1])); put(g.apply(a, []));`,
  ],
];

describe.each(BACKENDS)("#9490 the search of typed arrays on %s", (backend) => {
  it.each(ROWS)(
    "%s",
    { timeout: 300_000 },
    async (_, source) =>
      void (await agreesWithNode(
        PRELUDE + source,
        false,
        { ...runnerOptions(), ...laneOptions(backend) },
        freshRealmOut,
      )),
  );
});

/** A sequence of bytes and the scan `find` over it. */
const program = (backend: Backend) =>
  run(backend, (tx: PhysicalModuleReservations) => {
    const element: ValType = { kind: "i8" };
    const type = tx.reserveType("bytes", { kind: "array", name: "bytes", element, mutable: true }).typeIndex;
    const get = (index: number): NeutralInstr => ({ op: "local.get", index });
    const bytes = tx.reserveGlobal("held", "held", nullable(type), true);
    const held: NeutralInstr = { op: "global.get", index: 0 };
    const bodies: readonly (readonly [name: string, parameters: number, body: NeutralInstr[], result?: ValType])[] = [
      ["create", 1, [get(0), { op: "sequence.new_default", type }, { op: "global.set", index: 0 }]],
      ["set", 2, [held, get(0), get(1), { op: "sequence.set", type }]],
      ["find", 3, [held, get(0), get(1), get(2), find(type, { a: 3, aStart: 4, place: 5, last: 6, wanted: 7 })], I32],
    ];
    const functions = bodies.map(([name, parameters, , result]) =>
      tx.reserveFunction(name, name, { params: Array(parameters).fill(I32), results: result ? [result] : [] }),
    );
    tx.freezeReservations();
    tx.fillGlobal(bytes, [{ op: "object.null", type }]);
    bodies.forEach(([name, , body, result], index) => {
      const locals = result ? [nullable(type), I32, I32, I32, I32].map((type, at) => ({ name: `l${at}`, type })) : [];
      tx.fillFunction(functions[index]!, { locals, body });
      tx.defineExport(`export:${name}`, name, functions[index]!);
    });
  });

describe.each(BACKENDS)("#9490 the scan for a byte on %s", (backend) => {
  it("finds the first place in the range alone", () => {
    const exports = program(backend);
    const bytes = Array.from({ length: 70 }, (_, index) => ((index * 37) % 23) | (index % 3 ? 0x80 : 0));
    exports.create!(bytes.length);
    bytes.forEach((byte, index) => exports.set!(index, byte));
    const wrong: unknown[] = [];
    for (let start = 0; start <= 18; start++)
      for (let count = 0; count + start <= bytes.length; count++)
        for (const byte of [0, 5, 22, 0x80, 0x96, 0xff]) {
          const found = exports.find!(start, count, byte);
          if (found !== bytes.slice(start, start + count).indexOf(byte)) wrong.push({ start, count, byte, found });
        }
    expect(wrong).toEqual([]);
  });

  it("traps where it reads outside of the sequence, and on null", () => {
    const exports = program(backend);
    expect(outcome(() => exports.find!(0, 1, 0))).toBe("trap");
    exports.create!(20);
    for (const [start, count] of [
      [0, 21],
      [20, 1],
      [-1, 1],
      [3, 18],
    ])
      expect(
        outcome(() => exports.find!(start!, count!, 1)),
        `${start} ${count}`,
      ).toBe("trap");
  });
});
