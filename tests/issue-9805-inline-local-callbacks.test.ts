// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { irVal } from "../src/ir/core/types.js";
import { verifyIrFunction } from "../src/ir/runtime/verify.js";
import { irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import { irClosureMethodReference } from "../src/ir/core/closure-invocation-callables.js";
import { verifyAllocProvenance } from "../src/ir/analysis/alloc-verification.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { localCallbacks } from "../src/ir/passes/inline-callbacks.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { scalarizeRecords } from "../src/ir/passes/scalar-records.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { BACKENDS } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const ids = createTestIrFunctionIdentityFactory("issue-9805");
const carrier = irVal({ kind: "externref" });
const signature = { params: [carrier], returnType: carrier };

function fixture(mode: "ok" | "signature" | "missing" | "length" | "capture" | "self") {
  const registry = new AllocSiteRegistry();
  const make = (name: string) => new IrFunctionBuilder(ids.next(name), [carrier], false, registry);
  const b = make("identity");
  b.addParam("self", mode === "self" ? carrier : { kind: "closure", signature });
  const x = b.addParam("x", carrier);
  b.openBlock();
  b.terminate({ kind: "return", values: [x] });
  const leaf: IrFunction = {
    ...b.finish(),
    closureSubtype: {
      signature,
      captureFieldTypes: [],
      parameters: { kind: "fixed", count: 1, publicLength: mode === "length" ? 0 : 1 },
    },
  };
  const create = (builder: IrFunctionBuilder) =>
    builder.emitCoerceToExternref(
      builder.emitClosureNew(
        irUnitFuncRef(leaf),
        mode === "signature" ? { ...signature, params: [irVal({ kind: "f64" })] } : signature,
        [],
        [],
      ),
    );
  const h = make("helper");
  const p = h.addParam("callback", carrier);
  const arg = h.addParam("arg", carrier);
  h.openBlock();
  // An additional closure inside a helper must still be live when a later caller copies it.
  let value = mode === "ok" ? h.emitCall(irClosureMethodReference(1), [arg, create(h), arg], carrier) : arg;
  for (let i = 0; i < 11; i++)
    value =
      mode === "missing"
        ? h.emitCall(irClosureMethodReference(0), [arg, p], carrier)
        : h.emitCall(irClosureMethodReference(1), [arg, p, value], carrier);
  h.terminate({ kind: "return", values: [value] });
  const helper = h.finish();
  const c = make("outer");
  const input = c.addParam("input", carrier);
  c.openBlock();
  const result = c.emitCall(irUnitFuncRef(helper), [create(c), input], carrier);
  c.terminate({ kind: "return", values: [result] });
  const outer = c.finish();
  if (mode === "capture") {
    const creation = outer.blocks[0]!.instrs.find((i) => i.kind === "closure.new")!;
    Object.assign(creation, { captureFieldTypes: [carrier] });
  }
  return { registry, leaf, helper, outer };
}

describe("#9805 local callback copies", () => {
  it.each([true, false])("retains live provenance in either order (caller first %s)", (first) => {
    const { registry, leaf, helper, outer } = fixture("ok");
    const functions = inlineSmall(
      { functions: first ? [leaf, outer, helper] : [leaf, helper, outer] },
      registry,
    ).functions;
    const copies = localCallbacks(functions, registry);
    for (const fn of copies.functions) {
      expect(verifyAllocProvenance(fn, registry)).toEqual([]);
      const clean = deadCode(scalarizeRecords(fn, true, copies.callbacks), registry);
      expect(verifyIrFunction(clean)).toEqual([]);
      expect(verifyAllocProvenance(clean, registry)).toEqual([]);
      if (fn.unitId === outer.unitId) expect(clean.blocks[0]!.instrs).toEqual([]);
    }
  });
  it.each(["signature", "length", "self", "capture", "missing"] as const)(
    "keeps the original call on %s mismatch",
    (mode) => {
      const { registry, leaf, helper, outer } = fixture(mode);
      expect(localCallbacks([leaf, helper, outer], registry).functions[2]).toBe(outer);
    },
  );
});

const programs: Record<string, NumberProgram> = {
  "optional callback and both outcomes": [
    "function choose(x,y,n){return x?y(x):n?.(x)}",
    'return choose(true,()=>"abc",()=>"n").length*10+choose(false,()=>"abc",()=>"n").length;',
  ],
  "surplus argument effects": ["let count=0;function invoke(f){return f(7,++count)}", "return invoke(x=>x)*10+count;"],
  "surplus argument throws": [
    "function fail(){throw 42} function invoke(f){return f(fail())}",
    "try{return invoke(()=>1)}catch(e){return e}",
  ],
  "escaping identity": [
    "let saved;function invoke(f){saved=f;return f(3)}",
    "const f=x=>x;const n=invoke(f);saved.k=7;return saved===f?n+f.k:0;",
  ],
  "argument count": [
    "function invoke(f){return f(3,4)}",
    "return invoke(function(){return arguments.length*10+arguments[1]});",
  ],
  "capture and default": ["function invoke(f){return f()}", "let a=42;return invoke((x=1)=>a+x);"],
  receiver: ["function invoke(o){return o.f(2)}", "return invoke({x:4,f:function(v){return this.x+v}});"],
};
describe.each(BACKENDS)("#9805 %s", (backend) => {
  it.each(Object.keys(programs))("%s", async (name) => {
    const source = numberProgramSource(programs[name]!);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
});
