// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { internalGcCarriers } from "../src/backend/wasmgc/program/internal-gc-carriers.js";
import { projectClosedEqref } from "../src/backend/wasmgc/program/closed-eqref.js";
import { registeredNumberSlots, registerNumberSlots } from "../src/backend/wasmgc/program/number-projection.js";
import { specializeNumberRegions } from "../src/backend/wasmgc/program/number-regions.js";
import { type ValType, type WasmModule } from "../src/ir/types.js";
import { buildBoxNumberBody, buildBoxNumberLocals } from "../src/runtime/wasmgc/values/number-bodies.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import {
  type NeutralInstr,
  type PlainInstr,
  COMPARABLE_OBJECT,
  SMALL_INTEGER,
} from "../src/wasm/model/neutral-instructions.js";
import { emitGc, instantiate, neutralModule, onColumns } from "./helpers/neutral-programs.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// (#9025) Every read off an unknown value shares its base selector. Only this version runs its primitive arms.
const receivers = `
function read(v) { return v.marker; }
Number.prototype.marker = 1; String.prototype.marker = 2;
Boolean.prototype.marker = 3; Symbol.prototype.marker = 4;
if (read(1) !== 1 || read("x") !== 2 || read(true) !== 3 || read(Symbol()) !== 4) throw 70;
`;

const subject = `
var p = {}, trace = 0, changing = {}, bad = {}, source = {};
changing.valueOf = function() {
  trace = trace * 10 + 1;
  changing.valueOf = function() { trace = trace * 10 + 2; return 9; };
  return 1;
};
bad.valueOf = function() { if (++trace === 2) throw 71; return -1; };
Object.defineProperty(source, "x", {get: function() { return ++trace; }});
p.test = function(x) {
  return (x < 2 ? 1 : 0) + (x <= 3 ? 2 : 0) + (x > 2 ? 4 : 0) + (x >= 2 ? 8 : 0)
    + (x === 3 ? 16 : 0) + (x !== 3 ? 32 : 0);
};
p.sign = function(x) { return x < 2 && 1 / x < 0 ? 1 : 0; };
p.loop = function(x, y) {
  var r = 0;
  for (var i = 0; i < 4; i++) {
    r = r * 2 + (x < 2 ? 1 : 0);
    if (i === 1) x = y;
  }
  return r;
};
p.caught = function(x, y) {
  var a = x < 2;
  try { x = y; throw 5; } catch (e) { trace += e; }
  return (a ? 1 : 0) + (x < 2 ? 2 : 0);
};
p.reenter = function(x, n) {
  var a = x < 3;
  if (n) trace += p.reenter(4, 0);
  return (a ? 1 : 0) + (x <= 3 ? 2 : 0);
};
`;

const cases = [
  "p.test(1)",
  "p.test(3.25)",
  "p.test(changing)",
  "p.test(bad)",
  "p.test(Symbol())",
  "p.sign(0)",
  "p.sign(-0)",
  "p.test(NaN)",
  "p.test(Infinity)",
  "p.test(-1073741825)",
  "p.test('2')",
  "p.test(null)",
  "p.test(source.x)",
  "p.test(source.x) + p.test(source.x)",
  "p.loop(1, 3)",
  "p.loop(1, changing)",
  "p.caught(1, 3)",
  "p.reenter(2, 1)",
  "p.reenter(changing, 1)",
];

function instrument(captured: WasmModule) {
  const mod = structuredClone(captured);
  const projection = mod.functions.find((fn) => fn.name === "__project_number");
  if (!projection) throw new Error("Missing Number projection");
  const arms = projection.body.filter((op) => op.op === "if");
  expect(arms).toHaveLength(2);
  arms[0]!.then.unshift(...counter(mod, "small"));
  arms[1]!.then.unshift(...counter(mod, "double"));
  projection.body.splice(-2, 0, ...counter(mod, "miss"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("preserves numeric results, coercion order and throws with and without reads off primitives", async () => {
  const names = cases.map((_, i) => "row" + i);
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const bodies = cases.map(
    (expression) => `
      var result;
      try { result = ${expression}; }
      catch (e) {
        if (e === 71) result = 71;
        else if (e instanceof TypeError) result = 72;
        else throw e;
      }
      return result + trace * 100;`,
  );
  const rows = bodies.map((body, i) => `export function ${names[i]}() { ${body} }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    for (const withReads of [false, true]) {
      const source = (withReads ? receivers : "") + subject;
      spy.mockClear();
      const result = await compileFixture(source + rows, driver);
      expect(result.errors.map((e) => e.message)).toEqual([]);
      expect(requiredPreparedEmission(result)?.target).toBe("standalone");
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      const binary = new WebAssembly.Module(Uint8Array.from(result.binary));
      expect(WebAssembly.Module.imports(binary)).toEqual([]);
      const captured = lastEmitted(spy);
      if (!captured) throw new Error("Missing Prepared emission");
      expect(captured.functions.some((fn) => fn.name === "__property_read_base")).toBe(true);
      const counted = instrument(captured);
      for (const [i, expression] of cases.entries()) {
        const expected: unknown = runInNewContext('"use strict";\n' + source + "\n(function() {" + bodies[i] + "})();");
        for (const wasm of [binary, counted]) {
          const { exports } = new WebAssembly.Instance(wasm);
          (exports.__module_init as () => void)();
          // The first three rows exercise the three exits after initialization.
          const label = ["small", "double", "miss"][i];
          const count = wasm === counted && label ? (exports[label] as WebAssembly.Global) : undefined;
          const before = count ? Number(count.value) : 0;
          expect((exports["run" + i] as () => number)(), expression).toBe(expected);
          if (count) expect(Number(count.value), expression).toBeGreaterThan(before);
        }
      }
    }
  } finally {
    spy.mockRestore();
  }
}, 180_000);

function numberBoxFixture() {
  const base = neutralModule();
  const i32: ValType = { kind: "i32" };
  const f64: ValType = { kind: "f64" };
  const ext: ValType = { kind: "externref" };
  base.types.push(
    { kind: "struct", name: "Number", fields: [{ name: "value", type: f64, mutable: false }] },
    { kind: "func", params: [f64], results: [ext] },
    { kind: "func", params: [ext], results: [f64] },
    { kind: "func", params: [ext], results: [i32] },
    { kind: "func", params: [i32], results: [f64] },
  );
  base.globals.push({
    name: "undefined",
    type: { kind: "eqref" },
    mutable: false,
    init: [{ op: "object.null", type: COMPARABLE_OBJECT }],
  });
  const input = { op: "local.get", index: 0 } as const;
  const isSmall = [input, { op: "value.to_object" }, { op: "object.is", type: SMALL_INTEGER }] as const;
  base.functions.push(
    {
      name: "box",
      typeIdx: 1,
      exported: false,
      locals: buildBoxNumberLocals(),
      body: buildBoxNumberBody(0, 0),
    },
    {
      name: "unbox",
      typeIdx: 2,
      exported: false,
      locals: [],
      body: [
        ...isSmall,
        {
          op: "if",
          blockType: { kind: "val", type: f64 },
          then: [
            input,
            { op: "value.to_object" },
            { op: "object.as", type: SMALL_INTEGER },
            { op: "integer.unbox" },
            { op: "f64.convert_i32_s" },
          ],
          else: [
            input,
            { op: "value.to_object" },
            { op: "object.as", type: 0 },
            { op: "record.get", type: 0, field: 0 },
          ],
        },
      ],
    },
    {
      name: "isNumber",
      typeIdx: 3,
      exported: false,
      locals: [],
      body: [...isSmall, input, { op: "value.to_object" }, { op: "object.is", type: 0 }, { op: "i32.or" }],
    },
  );
  registerNumberSlots(base.types, { boxedNumber: 0, boxNumber: 0, unboxNumber: 1, isNumber: 2, primitiveTests: [] });
  return { base, input, i32, f64 };
}

it("tests f64 and signed i32 before boxing only for the registered ToBoolean", () => {
  const { base, input, i32, f64 } = numberBoxFixture();
  const toBoolean = base.functions.length;
  registerNumberSlots(base.types, { ...registeredNumberSlots(base.types)!, toBoolean });
  // Trap if either adjacent pair still calls the helper. isNumber has the same signature.
  base.functions.push({ name: "truth", typeIdx: 3, exported: false, locals: [], body: [{ op: "unreachable" }] });
  for (const [name, type, target] of [
    ["double", f64, toBoolean],
    ["signed", i32, toBoolean],
    ["other", f64, 2],
  ] as const) {
    const typeIdx = base.types.push({ kind: "func", params: [type], results: [i32] }) - 1;
    const body: NeutralInstr[] = [input];
    if (type === i32) body.push({ op: "f64.convert_i32_s" });
    body.push({ op: "call", funcIdx: 0 }, { op: "call", funcIdx: target });
    base.exports.push({ name, desc: { kind: "func", index: base.functions.length } });
    base.functions.push({ name, typeIdx, exported: true, locals: [], body });
  }
  const closed = internalGcCarriers(base);
  const mod = onColumns((packed) => projectClosedEqref(specializeNumberRegions(base, packed)), closed);
  for (const fn of mod.functions.slice(4, 6)) {
    const ops = fn.body.map((op) => op.op);
    expect(ops).not.toContain("call");
    expect(ops).not.toContain("f64.convert_i32_s");
  }
  const run = instantiate(emitGc(mod));
  for (const x of [0, -0, NaN, -Infinity, Infinity, -0.5, Number.MIN_VALUE]) expect(run.double!(x)).toBe(x ? 1 : 0);
  for (const x of [0, -1, -2147483648, 2147483647]) expect(run.signed!(x)).toBe(x ? 1 : 0);
  expect(run.other!(0)).toBe(1);
});

it("shares signed i32 boxing without changing unsigned conversion or Number values at the i31 bounds", () => {
  const { base, input, i32 } = numberBoxFixture();
  for (const [name, op] of [
    ["first", "f64.convert_i32_s"],
    ["second", "f64.convert_i32_s"],
    ["unsigned", "f64.convert_i32_u"],
  ] as const) {
    base.exports.push({ name, desc: { kind: "func", index: base.functions.length } });
    base.functions.push({
      name,
      typeIdx: 4,
      exported: true,
      locals: [],
      body: [input, { op }, { op: "call", funcIdx: 0 }, { op: "call", funcIdx: 1 }],
    });
  }
  const closed = internalGcCarriers(base);
  const mod = onColumns((packed) => projectClosedEqref(specializeNumberRegions(base, packed)), closed);
  const helpers = mod.functions.filter(({ name }) => name === "__box_signed_i32");
  expect(helpers).toHaveLength(1);
  const helper = helpers[0]!;
  const index = mod.functions.indexOf(helper);
  const signature = indexPhysicalTypes(mod.types).entries[helper.typeIdx]?.definition;
  expect(signature).toMatchObject({ kind: "func", params: [i32], results: [{ kind: "eqref" }] });
  for (const f of mod.functions.slice(3, 5))
    expect(f.body).toEqual([input, { op: "call", funcIdx: index }, { op: "call", funcIdx: 1 }]);
  expect(mod.functions[5]?.body).toEqual(base.functions[5]?.body);
  const arm = helper.body.find((op) => op.op === "if");
  if (!arm) throw new Error("Missing i31 range guard");
  arm.then.unshift(...counter(mod, "signedI31"));
  arm.else!.unshift(...counter(mod, "signedDouble"));
  const binary = new WebAssembly.Module(Uint8Array.from(emitGc(mod)));
  const { exports } = new WebAssembly.Instance(binary);
  const first = exports.first as (x: number) => number;
  const second = exports.second as (x: number) => number;
  const unsigned = exports.unsigned as (x: number) => number;
  const i31 = exports.signedI31 as WebAssembly.Global;
  const double = exports.signedDouble as WebAssembly.Global;
  for (const x of [-2147483648, -1073741825, -1073741824, -1, 0, 1073741823, 1073741824, 2147483647]) {
    const expectedArm = x >= -1073741824 && x < 1073741824 ? i31 : double;
    const before = Number(expectedArm.value);
    expect(first(x)).toBe(x);
    expect(second(x)).toBe(x);
    expect(unsigned(x)).toBe(x >>> 0);
    expect(Number(expectedArm.value)).toBe(before + 2);
  }
});

it("uses the current local's dominating i32 range only where every possible value fits i31", () => {
  const { base, input, f64 } = numberBoxFixture();
  const num = (value: number): PlainInstr => ({ op: "i32.const", value });
  const empty = { kind: "empty" } as const;
  const box = (unsigned = false): NeutralInstr[] => [
    input,
    { op: unsigned ? "f64.convert_i32_u" : "f64.convert_i32_s" },
    { op: "call", funcIdx: 0 },
    { op: "call", funcIdx: 1 },
  ];
  const branch = (test: NeutralInstr[], then: NeutralInstr[], otherwise: NeutralInstr[]): NeutralInstr[] => [
    ...test,
    { op: "if", blockType: { kind: "val", type: f64 }, then, else: otherwise },
  ];
  const aboveAscii: NeutralInstr[] = [input, num(128), { op: "i32.ge_u" }];
  const select = (small: NeutralInstr[]): NeutralInstr[] => branch(aboveAscii, box(), small);
  const replace: NeutralInstr[] = [num(2147483647), { op: "local.set", index: 0 }];
  const testArm = (ops: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body: ops });
  const loop = (body: NeutralInstr[]): NeutralInstr => ({ op: "loop", blockType: empty, body });
  const shared = box();
  const subjects: Record<string, { body: NeutralInstr[]; direct: number }> = {
    scanner: { body: select([testArm([num(0), { op: "br_if", depth: 0 }]), ...box()]), direct: 1 },
    reversedNegated: {
      body: branch([num(128), input, { op: "i32.gt_u" }, { op: "i32.eqz" }], box(), box()),
      direct: 1,
    },
    signedJoin: {
      body: branch(
        [input, num(-1073741824), { op: "i32.ge_s" }],
        branch([input, num(1073741823), { op: "i32.le_s" }], box(), box()),
        box(),
      ),
      direct: 1,
    },
    equality: { body: branch([input, num(7), { op: "i32.ne" }], box(), box()), direct: 1 },
    zero: { body: branch([input, { op: "i32.eqz" }], box(), box()), direct: 1 },
    signBoundary: { body: branch([input, num(-2147483584), { op: "i32.lt_u" }], box(), box()), direct: 0 },
    oneSignedBound: { body: branch([input, num(128), { op: "i32.lt_s" }], box(), box()), direct: 0 },
    unsignedConversion: { body: select(box(true)), direct: 0 },
    replacement: { body: select([...replace, ...box()]), direct: 0 },
    joinWrite: { body: select([num(1), { op: "if", blockType: empty, then: replace }, ...box()]), direct: 0 },
    branchBarrier: {
      body: select([{ op: "f64.const", value: -99 }, num(0), { op: "br_if", depth: 0 }, { op: "drop" }, ...box()]),
      direct: 0,
    },
    loopEntry: { body: select([loop([...box(), { op: "drop" }]), ...box()]), direct: 0 },
    repeatedChild: { body: branch(aboveAscii, shared, shared), direct: 0 },
  };
  const start = base.functions.length;
  for (const [name, { body }] of Object.entries(subjects)) {
    base.exports.push({ name, desc: { kind: "func", index: base.functions.length } });
    base.functions.push({ name, typeIdx: 4, exported: true, locals: [], body });
  }
  const closed = internalGcCarriers(base);
  const optimized = onColumns((packed) => projectClosedEqref(specializeNumberRegions(base, packed)), closed);
  const baseline = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(base)))).exports;
  const chosen = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(optimized)))).exports;
  for (const [index, [name, { direct }]] of Object.entries(subjects).entries()) {
    let count = 0;
    walkInstructions(optimized.functions[start + index]!.body, (op) => {
      if (op.op === "integer.box") count++;
    });
    expect(count, name).toBe(direct);
    for (const x of [-2147483648, -1073741825, -1073741824, -1, 0, 7, 127, 128, 1073741823, 1073741824, 2147483647]) {
      expect((chosen[name] as (x: number) => number)(x), name + " " + x).toBe(
        (baseline[name] as (x: number) => number)(x),
      );
    }
  }
});
