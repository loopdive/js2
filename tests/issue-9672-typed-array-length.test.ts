// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9672: the `length` of a value that turns out to be a TypedArray is read from the array, as long as no write has
// changed what the realm's getter is found through. The programs change every part of that way and compare with node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunctionVersions } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const PRELUDE = `var out = "";
function len(o) { return o.length; }
function put(o) { try { var n = len(o); out += (typeof n) + ":" + String(n) + ";"; } catch (e) { out += e.name + ";"; } }
var bytes = new Uint8Array(3), words = new Uint16Array([1, 2]), shared = Object.getPrototypeOf(Uint8Array.prototype);
function all() { put(bytes); put(words); put(new Float64Array(5)); put([1, 2]); put("abcd"); out += "|"; }
all();
`;

const ROWS: readonly (readonly [title: string, source: string])[] = [
  [
    "every kind of array, and what is none",
    `var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
for (var k = 0; k < kinds.length; k++) { put(new kinds[k](k)); put(new kinds[k]([1, 2, 3]).subarray(1)); }
put(new BigInt64Array(4)); put(new DataView(new ArrayBuffer(8))); put(new ArrayBuffer(8)); put({}); put({ length: "x" }); put(len); put(5); put(true); put(null); put(undefined); put(Uint8Array.prototype); put(shared);`,
  ],
  [
    "a property of its own",
    `bytes.length = 7; put(bytes); Object.defineProperty(bytes, "length", { value: 9, configurable: true }); put(bytes); delete bytes.length; put(bytes); words.other = 1; put(words);`,
  ],
  [
    "a length on the prototype of one kind",
    `Object.defineProperty(Uint8Array.prototype, "length", { value: 77, configurable: true }); all(); delete Uint8Array.prototype.length; all();`,
  ],
  [
    "a write that names a prototype as its receiver",
    `Reflect.set({}, "length", 47, Uint8Array.prototype); all(); ({ m() { super.length = 54; } }).m.call(Uint16Array.prototype); all();
class S { t() { super.length = 56; } } S.prototype.t.call(Float64Array.prototype); all(); Reflect.set(new Proxy({}, {}), "length", 58, Int32Array.prototype); put(new Int32Array(1));`,
  ],
  [
    "another getter",
    `Object.defineProperty(shared, "length", { get: function () { return "mine " + this.byteLength; } }); all();`,
  ],
  [
    "a getter that is gone",
    `delete shared.length; all(); Object.prototype.length = 4; all(); delete Object.prototype.length;`,
  ],
  [
    "a value in place of the getter",
    `Object.defineProperty(shared, "length", { value: 1, writable: true }); all(); bytes.length = 6; put(bytes);`,
  ],
  [
    "another write to a prototype",
    `Uint16Array.prototype.last = function () { return this[len(this) - 1]; }; out += words.last(); shared.first = 1; all();`,
  ],
  [
    "another prototype of the array",
    `Object.setPrototypeOf(bytes, { length: "other" }); all(); Object.setPrototypeOf(bytes, null); all(); Object.setPrototypeOf(bytes, Uint16Array.prototype); all(); Object.setPrototypeOf(bytes, [1, 2, 3, 4]); all();`,
  ],
  [
    "another prototype of the prototype",
    `Object.setPrototypeOf(Uint8Array.prototype, { length: "above" }); all(); Object.setPrototypeOf(Uint8Array.prototype, null); all();`,
  ],
  [
    "an object between the array and its prototype",
    `var between = Object.create(Uint8Array.prototype); Object.setPrototypeOf(bytes, between); all(); Object.defineProperty(between, "length", { value: 8 }); all();
var heir = Object.create(bytes); put(heir); var linked = Object.create(shared); put(linked); Object.setPrototypeOf(words, linked); put(words); Object.defineProperty(linked, "length", { value: 3 }); put(words);`,
  ],
  [
    "classes made from one",
    `class Plain extends Uint8Array {} class Own extends Uint8Array { get length() { return super.length + 100; } }
put(new Plain(3)); put(new Own(3)); Object.defineProperty(Plain.prototype, "length", { value: 5 }); put(new Plain(3));`,
  ],
  ["a detached buffer", `bytes.buffer.transfer(); all();`],
  [
    "a buffer that changes its size",
    `var buffer = new ArrayBuffer(8, { maxByteLength: 16 }), whole = new Uint8Array(buffer), part = new Uint16Array(buffer, 2, 2), rest = new Uint32Array(buffer, 4);
function show() { put(whole); put(part); put(rest); } show(); buffer.resize(16); show(); buffer.resize(5); show(); buffer.resize(1); show(); buffer.resize(8); show();`,
  ],
  ["a frozen prototype", `Object.freeze(Uint8Array.prototype); all(); Object.preventExtensions(bytes); all();`],
  [
    "Reflect and a computed key",
    `var key = "len" + "gth"; out += bytes[key] + ";" + Reflect.get(bytes, "length") + ";"; try { out += Reflect.get(shared, "length", bytes); } catch (e) { out += e.name; } out += ("length" in bytes) + ";";`,
  ],
];

describe("#9672 the length of a typed array", () => {
  it.each(ROWS)("%s", (_, source) => agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "on linear memory",
    async () => {
      const [ways] = ROWS.filter(([title]) => title.startsWith("a write that names"));
      const options = { ...runnerOptions(), ...laneOptions("linear") };
      await agreesWithNode(PRELUDE + ways![1], true, options as ReturnType<typeof runnerOptions>, freshRealmOut);
    },
    SLOW,
  );
  it(
    "is read from the array",
    async () => {
      const result = await compileAfterRpc(PRELUDE, { ...runnerOptions(), emitWat: true });
      expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
      const targets = watCallTargets(result.wat!, watFunctionVersions(result.wat!, "len"));
      expect(targets.some((target) => target.includes("typed-array-read-length"))).toBe(true);
    },
    SLOW,
  );
});
