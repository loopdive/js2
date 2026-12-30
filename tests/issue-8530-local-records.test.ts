// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8530 — an object literal that never leaves its function is not created. The first half gives one literal one use
// each on the IR: a use the pass does not know keeps the object. The second half compares whole programs with JS.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { forEachInstrDeep, irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { emitDefineDataProperty } from "../src/ir/objects/define-data-property.js";
import { scalarizeRecords } from "../src/ir/passes/scalar-records.js";
import { FULL_DATA_DESCRIPTOR, NON_ENUMERABLE_DATA_DESCRIPTOR } from "../src/shared/contracts/descriptor-word.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-8530");
const EXTERNREF = irVal({ kind: "externref" });
const BIT = irVal({ kind: "i32" });

const text = (b: IrFunctionBuilder, value: string) => b.emitCoerceToExternref(b.emitStringConst(value));
const call = (b: IrFunctionBuilder, name: string, args: readonly IrValueId[]) =>
  b.emitCall(irIntrinsicFuncRef(name), args, EXTERNREF);
const read = (b: IrFunctionBuilder, object: IrValueId, key: string) =>
  call(b, "js.object.get", [object, text(b, key), object]);
const write = (b: IrFunctionBuilder, object: IrValueId, key: string, value: IrValueId) =>
  b.emitCall(irIntrinsicFuncRef("js.object.set"), [object, text(b, key), value, object], BIT);

/** `function f(v) { const o = { x: v }; <use>; return <what use answers>; }` */
function withLiteral(
  use: (b: IrFunctionBuilder, object: IrValueId, value: IrValueId) => IrValueId,
  word = FULL_DATA_DESCRIPTOR,
): IrFunction {
  const b = new IrFunctionBuilder(identities.next("f"), [EXTERNREF], false, new AllocSiteRegistry());
  const value = b.addParam("v", EXTERNREF);
  b.openBlock();
  const object = call(b, "js.object.create-default", []);
  emitDefineDataProperty(b, object, text(b, "x"), value, word);
  b.terminate({ kind: "return", values: [use(b, b.emitCoerceToExternref(object), value)] });
  return b.finish();
}

function instructions(fn: IrFunction): IrInstr[] {
  const all: IrInstr[] = [];
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, (instr) => all.push(instr));
  return all;
}
const calls = (fn: IrFunction) => instructions(fn).filter((instr) => instr.kind === "call");

describe("#8530 a literal whose every use is known", () => {
  it("a read is the value the field was given", () => {
    const fn = scalarizeRecords(withLiteral((b, o) => read(b, o, "x")));
    expect(calls(fn)).toEqual([]);
    expect(fn.slots).toBeUndefined();
    expect(fn.blocks[0]!.terminator).toMatchObject({ values: [fn.params[0]!.value] });
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("a discarded view never contributes a negative alias id", () => {
    const fn = withLiteral((_b, _o, value) => value);
    const block = fn.blocks[0]!;
    const view = block.instrs.at(-1)!;
    expect(view.kind).toBe("coerce.to_externref");
    const instrs = [...block.instrs.slice(0, -1), { ...view, result: null, resultType: null }];
    const dropped = { ...fn, blocks: [{ ...block, instrs }] };
    expect(scalarizeRecords(dropped)).toBe(dropped);
  });

  it("a field that is written is a slot, and the write succeeds", () => {
    const fn = scalarizeRecords(
      withLiteral((b, o) => {
        write(b, o, "x", text(b, "new"));
        return read(b, o, "x");
      }),
    );
    expect(calls(fn)).toEqual([]);
    expect(fn.slots).toHaveLength(1);
    expect(instructions(fn).map((instr) => instr.kind)).toEqual(
      expect.arrayContaining(["slot.write", "slot.write", "slot.read"]),
    );
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("a literal in a field of another one goes with it", () => {
    const fn = scalarizeRecords(
      withLiteral((b, inner) => {
        const outer = call(b, "js.object.create-default", []);
        emitDefineDataProperty(b, outer, text(b, "o"), inner, FULL_DATA_DESCRIPTOR);
        return read(b, read(b, outer, "o"), "x");
      }),
    );
    expect(calls(fn)).toEqual([]);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it.each<[string, (b: IrFunctionBuilder, o: IrValueId, v: IrValueId) => IrValueId]>([
    ["returned", (_, o) => o],
    [
      "thrown",
      (b, o, v) => {
        b.emitThrow(o);
        return v;
      },
    ],
    ["an argument of a call", (b, o) => call(b, "js.object.own-keys", [o])],
    [
      "the value of a field of an object that stays",
      (b, o, v) => {
        write(b, v, "y", o);
        return v;
      },
    ],
    [
      "the value of its own field",
      (b, o) => {
        write(b, o, "x", o);
        return read(b, o, "x");
      },
    ],
    [
      "a slot",
      (b, o, v) => {
        b.emitSlotWrite(b.declareSlot("s", { kind: "externref" }), o);
        return v;
      },
    ],
    ["a key", (b, o, v) => call(b, "js.object.get", [v, o, v])],
    ["read by a key it does not define", (b, o) => read(b, o, "y")],
    ["read by a key that is not known", (b, o, v) => call(b, "js.object.get", [o, v, o])],
    ["read for another receiver, whose getter may run", (b, o, v) => call(b, "js.object.get", [o, text(b, "x"), v])],
    [
      "written with a new key",
      (b, o, v) => {
        write(b, o, "y", v);
        return v;
      },
    ],
    [
      "redefined after something has seen it",
      (b, o, v) => {
        const seen = read(b, o, "x");
        emitDefineDataProperty(b, o, text(b, "x"), v, FULL_DATA_DESCRIPTOR);
        return seen;
      },
    ],
    [
      "compared",
      (b, o, v) => {
        return b.emitCoerceToExternref(b.emitIntrinsic("js.value.strict_eq", [o, v]));
      },
    ],
    ["one arm of a selection", (b, o, v) => b.emitSelect(b.emitRefIsNull(v), o, v, EXTERNREF)],
  ])("the object stays when it is %s", (_, use) => {
    const fn = withLiteral(use);
    expect(scalarizeRecords(fn)).toBe(fn);
  });

  it("the object stays when a field is not a plain data property", () => {
    const fn = withLiteral((b, o) => read(b, o, "x"), NON_ENUMERABLE_DATA_DESCRIPTOR);
    expect(scalarizeRecords(fn)).toBe(fn);
  });

  it("the object stays in a function that suspends", () => {
    const fn: IrFunction = { ...withLiteral((b, o) => read(b, o, "x")), funcKind: "generator" };
    expect(scalarizeRecords(fn)).toBe(fn);
  });
});

const PROGRAMS = {
  reads: `let t = 0; for (let i = 0; i < n; i++) { const p = { dx: i, dy: i + 1 }; t += p.dx * p.dy; } return t;`,
  writes: `let t = 0; for (let i = 0; i < n; i++) { const p = { x: i, y: 1 }; p.x = 5; p.y += i; t += p.x + p.y; } return t;`,
  nested: `const p = { x: n, q: { z: 1 } }; return p.q.z + p.x;`,
  twice: `const p = { x: n, x: 2 }; return p.x;`,
  branch: `const p = { x: n }; if (p.x > 3) { p.x = 9; } else { p.x = p.x + 0.5; } return p.x;`,
  caught: `const p = { x: 1 }; try { p.x = 2; if (n > 1) throw 1; p.x = 3; } catch (e) { return p.x; } return p.x * 10;`,
  captured: `const p = { x: 1 }; const add = () => { p.x += n; }; add(); add(); return p.x;`,
  inherited: `Object.prototype.z = 5; const p = { x: 1 }; const r = p.z + p.x; delete Object.prototype.z; return r;`,
  shadows: `Object.defineProperty(Object.prototype, "w", { get() { return 50; }, configurable: true });
    const p = { w: n }; const r = p.w; delete Object.prototype.w; return r;`,
  identity: `const p = { x: n }; const q = { x: n }; return (p === q ? 1 : 0) + (p === p ? 2 : 0);`,
  deleted: `const p = { x: n }; delete p.x; return p.x === undefined ? 1 : 2;`,
};

describe("#8530 programs agree with JavaScript", () => {
  it("on every row", async () => {
    const names = Object.keys(PROGRAMS);
    const source = Object.entries(PROGRAMS)
      .map(([name, body]) => `export function ${name}(n) { ${body} }`)
      .join("\n");
    const build = await compilePreparedBenchmark(
      typedEntryProgram(
        source,
        names.map((name) => ({ name, arity: 1 })),
      ),
      { target: "standalone" },
    );
    if (!build.ok) throw new Error(build.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    for (const [name, body] of Object.entries(PROGRAMS)) {
      const js = new Function("n", body) as (n: number) => number;
      for (const n of [0, 1, 4, 7.5])
        expect([name, n, (exports[name] as (n: number) => number)(n)]).toEqual([name, n, js(n)]);
    }
  });
});

describe("#9775 grouped literal definitions", () => {
  it.each(["break", "throw"])("preserves the partial object after a nested %s", (exit) => {
    const b = new IrFunctionBuilder(identities.next("escape"), [EXTERNREF], false, new AllocSiteRegistry());
    const v = b.addParam("v", EXTERNREF);
    b.openBlock();
    const label = b.freshLoopLabel();
    let object!: IrValueId;
    const body = b.collectBodyInstrs(() => {
      object = call(b, "js.object.create-default", []);
      emitDefineDataProperty(b, object, text(b, "x"), v, FULL_DATA_DESCRIPTOR);
      const cond = b.emitRefIsNull(v);
      const then = b.collectBodyInstrs(() => {
        if (exit === "break") b.emitBrLabel(label, "break");
        else b.emitThrow(v);
      });
      b.emitIfStmt({ cond, then, else: [] });
      emitDefineDataProperty(b, object, text(b, "y"), v, FULL_DATA_DESCRIPTOR);
    });
    if (exit === "break") b.emitLabeledBlock({ label, body });
    else b.emitTry({ body, catchClause: { payloadSlot: -1, body: [] } });
    b.terminate({ kind: "return", values: [object] });
    const fn = b.finish();
    expect(verifyIrFunction(fn)).toEqual([]);
    expect(scalarizeRecords(fn, true)).toBe(fn);
  });
  it("does not move the allocation across the first occurrence of a shared write", () => {
    const b = new IrFunctionBuilder(identities.next("shared"), [EXTERNREF], false, new AllocSiteRegistry());
    const v = b.addParam("v", EXTERNREF);
    b.openBlock();
    const object = call(b, "js.object.create-default", []);
    emitDefineDataProperty(b, object, text(b, "x"), v, FULL_DATA_DESCRIPTOR);
    b.emitSlotWrite(b.declareSlot("saved", { kind: "externref" }), object);
    emitDefineDataProperty(b, object, text(b, "y"), v, FULL_DATA_DESCRIPTOR);
    b.terminate({ kind: "return", values: [object] });
    const fn = b.finish(),
      block = fn.blocks[0]!;
    const shared = block.instrs.find((i) => i.kind === "slot.write")!;
    expect(shared).toBeDefined();
    const repeated = { ...fn, blocks: [{ ...block, instrs: [...block.instrs, shared] }] };
    expect(verifyIrFunction(repeated)).toEqual([]);
    const after = scalarizeRecords(repeated, true);
    expect(verifyIrFunction(after)).toEqual([]);
    const { instrs } = after.blocks[0]!;
    const creation = instrs.findIndex((i) => i.result === object);
    // Only the first definition stands in front of the write, so the allocation goes no further than there.
    expect(instrs.slice(creation, creation + 3).map(({ kind }) => kind)).toEqual(["call", "call", "slot.write"]);
    expect(instrs.filter(({ kind }) => kind === "slot.write")).toHaveLength(2);
  });
});
