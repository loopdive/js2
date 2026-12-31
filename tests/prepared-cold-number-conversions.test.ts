// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { fusePropertyConsumers } from "../src/backend/wasmgc/program/fused-property-numbers.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { f64Const, i32Const, localGet, localSet } from "../src/runtime/wasmgc/values/emit-idioms.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { emitGc, neutralModule } from "./helpers/neutral-programs.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var out = "", trace = "", count = 0;
  function note(value) { out += "|" + value; }
  function classify(o) {
    var value = o.amount, score = 0;
    if (value >= 11) score += 1;
    if (value < 0) score += 2;
    if (value <= 10) score += 4;
    if (value > 10) score += 8;
    if (1 / value < 0) score += 16;
    return score;
  }
  function check(value) { note(classify({ amount: value })); }
  // Request the same read-base normalization for each primitive receiver.
  note(classify(1)); note(classify("a")); note(classify(true));
  note(classify(new Number(1))); note(classify(new String("a"))); note(classify(new Boolean(false)));
  check(-1073741824); check(-1); check(0); check(11); check(1073741823);
  check(10.5); check(NaN); check(-0); check(null); check(undefined); check("12");

  // Save the result of Get once. Each numeric use still performs its own ToPrimitive.
  var changing = { get amount() {
    trace += "g";
    Object.defineProperty(this, "amount", { value: 12, writable: true });
    return { valueOf: function() { trace += "v"; changing.amount = -1; return 10.5; } };
  }};
  note(classify(changing)); note(classify(changing));
  try { classify({ get amount() { trace += "X"; throw 42; } }); } catch (e) { note(e); }
  var failing = { get amount() {
    trace += "G";
    return { valueOf: function() {
      trace += "V";
      if (++count === 2) throw 43;
      return 11;
    }};
  }};
  try { classify(failing); } catch (e) { note(e); }
  note(trace);
`;

function instrument(original: WasmModule) {
  const mod = structuredClone(original);
  const subject = mod.functions.find((fn) => fn.name === "classify");
  const shared = mod.functions.find((fn) => fn.name === "__convert_read_number");
  if (!subject || !shared) throw new Error("Missing classification function or shared conversion");
  const signed: Instr[][] = [];
  let uses = 0;
  walkInstructionDag(subject.body, (op) => {
    if (op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)] === shared) uses++;
    if (op.op === "if" && op.then.some((step) => step.op === "i31.get_s")) signed.push(op.then);
  });
  expect(uses, "multiple saved-value conversions in classify").toBeGreaterThan(1);
  expect(signed.length, "inline signed comparisons").toBeGreaterThan(1);
  const fast = counter(mod, "signed");
  for (const arm of signed) arm.unshift(...fast);
  shared.body.unshift(...counter(mod, "converted"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("shares the cold conversion of a saved field without replaying Get or caching coercion", async () => {
  const expected = freshRealmOut(script);
  expect(expected.endsWith("|8|22|42|43|gvvvvvXGVV")).toBe(true);
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const plain = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(plain)).toEqual([]);
    (new WebAssembly.Instance(plain).exports.__module_init as () => void)();

    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing Wasm emission");
    const { exports } = new WebAssembly.Instance(instrument(captured));
    (exports.__module_init as () => void)();
    for (const name of ["signed", "converted"])
      expect((exports[name] as WebAssembly.Global).value, name).toBeGreaterThan(0);
  } finally {
    emission.mockRestore();
  }
}, 90_000);

it("keeps a slow result read by a later branch while sharing two private conversions", () => {
  const mod = neutralModule();
  const anyref = { kind: "anyref" } as const;
  const f64 = { kind: "f64" } as const;
  const blockType = { kind: "val", type: f64 } as const;
  const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
  const convert = (scratch: number): NeutralInstr[] => [
    localGet(0),
    call(1),
    {
      op: "if",
      blockType,
      then: [localGet(0), call(2)],
      else: [localGet(0), call(3), localSet(scratch), localGet(scratch)],
    },
    { op: "drop" },
  ];
  mod.types.push(
    { kind: "func", params: [], results: [anyref] },
    { kind: "func", params: [anyref], results: [{ kind: "i32" }] },
    { kind: "func", params: [anyref], results: [f64] },
    { kind: "func", params: [], results: [f64] },
    { kind: "struct", name: "Number", fields: [{ name: "n", type: f64, mutable: false }] },
  );
  mod.functions.push(
    { name: "read", typeIdx: 0, exported: false, locals: [], body: [{ op: "object.null", type: COMPARABLE_OBJECT }] },
    { name: "isNumber", typeIdx: 1, exported: false, locals: [], body: [i32Const(0)] },
    { name: "unbox", typeIdx: 2, exported: false, locals: [], body: [{ op: "unreachable" }] },
    { name: "slow", typeIdx: 2, exported: false, locals: [], body: [f64Const(42)] },
    {
      name: "probe",
      typeIdx: 3,
      exported: true,
      locals: [
        { name: "saved", type: anyref },
        { name: "visible", type: f64 },
        { name: "private", type: f64 },
      ],
      body: [
        call(0),
        localSet(0),
        ...convert(1),
        ...convert(2),
        ...convert(2),
        i32Const(1),
        { op: "if", blockType, then: [localGet(1)], else: [{ op: "unreachable" }] },
      ],
    },
  );
  mod.exports.push({ name: "probe", desc: { kind: "func", index: 4 } });
  const fused = fusePropertyConsumers(
    mod,
    { isNumber: 1, unboxNumber: 2, boxedNumber: 4, primitiveTests: [] },
    [0],
    -1,
    (op) => op,
  );
  const shared = fused.functions.find((fn) => fn.name === "__convert_read_number");
  if (!shared) throw new Error("Missing shared conversion");
  shared.body.unshift(...counter(fused, "outlined"));
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(emitGc(fused))));
  expect((exports.probe as () => number)()).toBe(42);
  expect((exports.outlined as WebAssembly.Global).value).toBe(2);
});
