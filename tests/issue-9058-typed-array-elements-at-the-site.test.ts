// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9058 — a program that holds TypedArrays reads and writes their Number elements by one call with plain numbers.
import { describe, expect, it } from "vitest";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { forEachInstrDeep, type IrInstr, type IrInstrIf } from "../src/ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { irVal } from "../src/ir/nodes.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { irBool } from "../src/ir/numeric/boolean-brand.js";
import { splitNumbers } from "../src/ir/passes/split-numbers.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `var out = "", log = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : String(v)) + ":" + typeof v + ";"; }
function attempt(f, a, b, c) { try { put(f(a, b, c)); } catch (e) { put(e instanceof TypeError ? "TypeError" : e); } }
function read(o, i) { return o[i]; }
function write(o, i, v) { return o[i] = v; }
function strictWrite(o, i, v) { "use strict"; return o[i] = v; }
function add(o, i, v) { return o[i] += v; }
function step(o, i) { return o[i]++; }
function traced(name, v) { log += name; return v; }
var kinds = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array];
var keys = [0, -0, 1, 2, 3, -1, 1.5, NaN, Infinity, 2147483648, 4294967296, 1e21, "0", "1", "-0", "1.5", "01", "length", "x", null, undefined, true,
  { toString: function () { log += "k"; return "1"; } }];
var values = [200.7, -1.5, NaN, -0, 70000, Infinity, "12", "x", null, undefined, true, { valueOf: function () { log += "v"; return 5; } }];
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "every kind of array, key and value",
    `for (var kind of kinds) {
  var list = new kind(3);
  for (var value of values) { attempt(write, list, 1, value); put(list[1]); attempt(add, list, 0, value); attempt(step, list, 2); }
  for (var key of keys) { attempt(read, list, key); attempt(strictWrite, list, key, 7); attempt(read, list, key);
    // Node converts an object key of a compound assignment twice.
    if (typeof key !== "object") attempt(add, list, key, 1.5); }
  put(Array.prototype.join.call(list)); put(Object.keys(list).join());
}
put(log);`,
  ],
  [
    "one site for typed arrays and every other value",
    `Object.prototype[5] = "five";
var objects = [new Uint8Array([9, 8]), [1, 2], { 0: "a", 1: "b" }, function () {}, new String("s"), Object.freeze([1, 2, 3]),
  new ArrayBuffer(4), new DataView(new ArrayBuffer(4)), null, undefined];
for (var o of objects) for (var i of [0, 1, 5]) { attempt(read, o, i); attempt(write, o, i, 4.5); attempt(read, o, i); }
delete Object.prototype[5];`,
  ],
  [
    "a Proxy as the value and as the receiver",
    `var proxy = new Proxy({}, {}), over = new Proxy([1, 2], {});
for (var o of [{}, [], [1, 2]]) for (var key of ["x", 0, 1]) { write(o, key, proxy); put(read(o, key) === proxy); }
put(read(over, 1)); write(over, 1, 7); put(read(over, 1)); write(over, 0, proxy); put(read(over, 0) === proxy);
put(read(proxy, 0));`,
  ],
  [
    "the order of the operands, and a value whose conversion writes another element",
    `var list = new Int16Array(2);
traced("a", list)[traced("b", 1)] = traced("c", 9); put(list[1]);
traced("d", list)[traced("e", 5)] = traced("f", { valueOf: function () { log += "g"; return 1; } });
try { traced("h", null)[traced("i", 0)] = traced("j", 1); } catch (e) { put(e instanceof TypeError); }
list[0] = { valueOf: function () { list[1] = 77; return 3; } }; put(list.join()); put(log);`,
  ],
  [
    "BigInt arrays, whose elements are no Numbers",
    `var big = new BigInt64Array(2); put(write(big, 0, 5n)); put(read(big, 0)); put(read(big, 2)); attempt(write, big, 0, 1); attempt(write, new Uint8Array(1), 0, 1n);`,
  ],
  [
    "a short view ends before the backing store at every element width",
    `for (var kind of kinds) {
  var full = new kind([4, 8, 12, 16]), part = new kind(full.buffer, kind.BYTES_PER_ELEMENT, 2);
  for (var index of [-1, -0, 1, 1.5, 2, 3, 0x40000000]) put(read(part, index));
  full.buffer.transfer(); put(read(part, 0));
}`,
  ],
  [
    "a buffer that changes its size",
    `var buffer = new ArrayBuffer(4, { maxByteLength: 16 }), all = new Uint16Array(buffer), two = new Uint8Array(buffer, 2, 2);
function look() { for (var i = 0; i < 7; i++) { put(read(all, i)); put(write(two, i, i + 1)); put(read(two, i)); } }
look(); buffer.resize(12); write(all, 5, 9); look(); buffer.resize(3); look(); buffer.resize(16); look(); buffer.transfer(); look();`,
  ],
];

describe.each(["wasmgc", "linear"] as const)("#9058 typed array elements at the site on %s", (backend) => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    },
    SLOW,
  );
});

describe("#9058 a computed key of the element calls", () => {
  it.each(["read", "write"])("gets its box where the %s found no element", (access) => {
    const [I32, F64, CARRIER] = (["i32", "f64", "externref"] as const).map((kind) => irVal({ kind }));
    const b = new IrFunctionBuilder(createTestIrFunctionIdentityFactory("issue-9058").next("f"), [CARRIER!]);
    const [cond, number, other] = [b.addParam("cond", I32!), b.addParam("number", F64!), b.addParam("other", CARRIER!)];
    const box = () => b.emitIntrinsic("js.number.box", [number])!;
    b.openBlock();
    const key = b.emitIfElseValue(cond, box, () => other, CARRIER!);
    const index = b.emitIfElseValue(
      b.emitIntrinsic("js.value.is_number", [key])!,
      () => b.emitIntrinsic("js.number.unbox", [key])!,
      () => b.emitConst({ kind: "f64", value: NaN }, F64!),
      F64!,
    );
    const target = irIntrinsicFuncRef(`js.object.typed-array-${access}-number`);
    const reads = access === "read";
    const answer = b.emitCall(target, reads ? [other, index] : [other, index, number], reads ? F64! : I32!)!;
    const found = reads ? b.emitBinary("f64.eq", answer, answer, irBool()) : answer;
    const general = () => {
      b.emitIntrinsic("js.value.is_string", [key]);
      return other;
    };
    b.terminate({ kind: "return", values: [b.emitIfElseValue(found, () => other, general, CARRIER!)] });
    const fn = splitNumbers(b.finish());
    expect(verifyIrFunction(fn)).toEqual([]);
    const last = fn.blocks[0]!.instrs.at(-1) as IrInstrIf;
    const boxes = (ops: readonly IrInstr[]) => {
      let count = 0;
      for (const op of ops)
        forEachInstrDeep(op, (instr) => void (instr.kind === "intrinsic" && instr.id === "js.number.box" && count++));
      return count;
    };
    expect([boxes(fn.blocks[0]!.instrs), boxes(last.else)]).toEqual([1, 1]);
  });
});

describe("#9058 the code of a site", () => {
  const callsOf = async (source: string): Promise<string[]> => {
    const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const names = watFunctionNames(result.wat!);
    const body = watFunction(result.wat!, names.find((name) => /\bcopy$/.test(name))!);
    return [...body.matchAll(/\bcall (\d+)/g)].map((call) => names[Number(call[1])]!);
  };
  const copy = `function copy(o, i) { o[i] = o[i + 1]; }\n`;

  it(
    "asks for the element first where a TypedArray is one of several values, and only there",
    async () => {
      const element = (calls: string[]) =>
        calls.filter((name) => /typed-array-(read|write)-number$/.test(name)).map((name) => name.split("-").at(-2));
      const mixed = `${copy}copy(new Uint8Array(2), 0); copy([1, 2], 0); var out = "";`;
      expect(element(await callsOf(mixed))).toEqual(["read", "write"]);
      for (const only of ["[1, 2]", "new Uint8Array(2)"])
        expect(element(await callsOf(`${copy}copy(${only}, 0); var out = "";`))).toEqual([]);
    },
    SLOW,
  );
});
