// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var out = "", box = { amount: 0 };
  function note(value) { out += "|" + value; }
  function atLeast(o) { return o.amount >= 11; }
  function below(o) { return o.amount < 0; }
  function upper(o) { return o.amount <= 1073741823; }
  function lower(o) { return o.amount > -1073741823; }
  function difference(o) { return o.amount - 11; }
  function fractional(o) { return o.amount < 1.5; }
  function beyond(o) { return o.amount >= 2147483648; }
  function check(value) {
    box.amount = value;
    note(atLeast(box)); note(below(box)); note(upper(box)); note(lower(box));
    note(difference(box)); note(fractional(box)); note(beyond(box));
  }
  // Demand the shared read-base normalization for every admitted primitive receiver.
  note(atLeast(1)); note(atLeast("a")); note(atLeast(new String("a"))); note(atLeast(true));
  note(atLeast(new Number(1))); note(atLeast(new Boolean(false)));
  check(-1073741824); check(-1); check(-0); check(1); check(10); check(11); check(1073741823);
  check(-2147483648); check(2147483647); check(2147483648); check(10.75); check(NaN);
  check(Infinity); check("12"); check(null); check(undefined); check(true);

  var changing = { get amount() {
    note("get");
    Object.defineProperty(this, "amount", { value: -1 });
    return { valueOf: function() { note("convert"); note(atLeast(changing)); return 11; } };
  }};
  note(atLeast(changing)); note(atLeast(changing));
  try { atLeast({ get amount() { note("throw getter"); throw 42; } }); } catch (e) { note(e); }
  try { atLeast({ amount: { valueOf: function() { note("throw conversion"); throw 43; } } }); }
  catch (e) { note(e); }
`;

function conversions(mod: WasmModule, name: string) {
  const fn = mod.functions.find((item) => item.name === name);
  if (!fn) throw new Error("Missing " + name);
  const arms: Extract<Instr, { op: "if" }>[] = [];
  walkInstructionDag(fn.body, (op) => {
    if (op.op === "if" && op.then.some((item) => item.op === "i31.get_s")) arms.push(op);
  });
  return arms;
}

function conversion(mod: WasmModule, name: string) {
  const arms = conversions(mod, name);
  expect(arms, name).toHaveLength(1);
  return arms[0]!;
}

it("compares signed i31 properties directly and preserves coercions and exceptions on other values", async () => {
  const expected = freshRealmOut(script);
  const emission = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const wasm = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    (new WebAssembly.Instance(wasm).exports.__module_init as () => void)();

    const mod = structuredClone(lastEmitted(emission)!);
    const guard = conversion(mod, "atLeast");
    expect(guard.then.slice(-3)).toMatchObject([
      { op: "i31.get_s" },
      { op: "i32.const", value: 11 },
      { op: "i32.ge_s" },
    ]);
    expect(guard.else?.slice(-2)).toMatchObject([{ op: "f64.const", value: 11 }, { op: "f64.ge" }]);
    expect(conversion(mod, "below").then.at(-1)?.op).toBe("i32.lt_s");
    expect(conversion(mod, "upper").then.at(-1)?.op).toBe("i32.le_s");
    expect(conversion(mod, "lower").then.at(-1)?.op).toBe("i32.gt_s");
    // Constants that no small integer equals, and arithmetic, take the number of the value.
    for (const name of ["difference", "fractional", "beyond"]) expect(conversions(mod, name), name).toEqual([]);

    // Record runtime activation independently from the uninstrumented agreement check.
    guard.then.unshift(...counter(mod, "signed"));
    guard.else!.unshift(...counter(mod, "fallback"));
    const instrumented = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const exports = new WebAssembly.Instance(instrumented).exports;
    (exports.__module_init as () => void)();
    for (const key of ["signed", "fallback"])
      expect((exports[key] as WebAssembly.Global).value, key).toBeGreaterThan(0);
  } finally {
    emission.mockRestore();
  }
}, 90_000);
