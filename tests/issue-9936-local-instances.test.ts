// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9936 — an instance whose fields only are used is not created, also where a function that takes objects from outside
// of the program reads them. The first half gives one instance one use each on the IR, the second one compares whole
// programs with JS.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { compile } from "../src/index.js";
import { irClassTypeRef } from "../src/ir/abi-bindings.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/core/nodes.js";
import { type IrClassShape, type IrType, irVal } from "../src/ir/core/types.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { scalarizeInstances } from "../src/ir/passes/scalar-instances.js";
import { verifyIrFunction } from "../src/ir/runtime/verify.js";
import { createTestIrClassId, createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-9936");
const EXTERNREF = irVal({ kind: "externref" });
const I32 = irVal({ kind: "i32" });

const shapeOf = (name: string, parent?: IrClassShape): IrClassShape => ({
  classId: createTestIrClassId(name),
  className: name,
  fields: [
    { name: "prototype", type: EXTERNREF },
    { name: "a", type: I32 },
  ],
  methods: [],
  constructorParams: [EXTERNREF, I32],
  ...(parent && { parent }),
});
const F64 = irVal({ kind: "f64" });
const PARENT = shapeOf("Parent");
const POINT = shapeOf("Point", PARENT);
const OTHER = shapeOf("Other");

type Use = (b: IrFunctionBuilder, point: IrValueId, value: IrValueId) => IrValueId;

/** `function f(prototype, value) { const p = new Point(value); return <what use answers>; }` */
function withPoint(use: Use, registry = new AllocSiteRegistry()): IrFunction {
  const b = new IrFunctionBuilder(identities.next("f"), [I32], false, registry);
  const [prototype, value] = [b.addParam("prototype", EXTERNREF), b.addParam("value", I32)];
  b.openBlock();
  b.terminate({ kind: "return", values: [use(b, b.emitClassNew(POINT, [prototype, value]), value)] });
  return b.finish();
}

function instructions(fn: IrFunction): IrInstr[] {
  const all: IrInstr[] = [];
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, (instr) => all.push(instr));
  return all;
}
const kinds = (fn: IrFunction) => instructions(fn).map(({ kind }) => kind);
const carried = (b: IrFunctionBuilder, point: IrValueId) => b.emitCoerceToExternref(point);
const as = (b: IrFunctionBuilder, value: IrValueId, shape: IrClassShape) =>
  b.emitFrameHeld(value, { kind: "class", shape });

describe("#9936 an instance whose every use is known", () => {
  it.each<[string, Use, string[]]>([
    ["a read is the value the field was given", (b, p) => b.emitClassGet(p, "a", I32), []],
    ["so it is through a cast", (b, p) => b.emitClassGet(as(b, carried(b, p), PARENT), "a", I32), []],
    [
      "a field that is stored to becomes a slot",
      (b, p, value) => {
        b.emitClassSet(p, "a", value);
        return b.emitClassGet(p, "a", I32);
      },
      ["slot.write", "slot.write", "slot.read"],
    ],
    ["its class is known", (b, p) => b.emitClassInstanceOf(p, PARENT), ["const"]],
    ["it is not null", (b, p) => b.emitRefIsNull(carried(b, p)), ["const"]],
  ])("%s", (_, use, left) => {
    const registry = new AllocSiteRegistry();
    const fn = scalarizeInstances(withPoint(use, registry), registry);
    expect(kinds(fn)).toEqual(left);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("answers no test for a class it does not have", () => {
    const [test] = instructions(scalarizeInstances(withPoint((b, p) => b.emitClassInstanceOf(p, OTHER))));
    expect(test).toMatchObject({ kind: "const", value: { value: false } });
  });

  it.each<[string, Use]>([
    [
      "a function gets it",
      (b, p, value) => {
        b.emitCall(irIntrinsicFuncRef("js.object.get"), [carried(b, p), carried(b, p), carried(b, p)], EXTERNREF);
        return value;
      },
    ],
    [
      "a slot holds it",
      (b, p, value) => {
        b.emitSlotWrite(b.declareSlot("kept", { kind: "externref" }), carried(b, p));
        return value;
      },
    ],
    [
      "another instance holds it",
      (b, p, value) => {
        const outer = b.emitClassNew(POINT, [carried(b, p), value]);
        b.emitCall(irIntrinsicFuncRef("js.object.has"), [carried(b, outer), carried(b, outer)], I32);
        return value;
      },
    ],
    ["a cast fails on it", (b, p) => b.emitClassGet(as(b, carried(b, p), OTHER), "a", I32)],
    [
      "a field of its own holds it",
      (b, p, value) => {
        b.emitClassSet(p, "prototype", carried(b, p));
        return value;
      },
    ],
    [
      "a field that it does not have itself holds it",
      (b, p, value) => {
        const holder: IrClassShape = {
          ...OTHER,
          fields: [{ name: "held", type: EXTERNREF }],
          constructorParams: [EXTERNREF],
        };
        const other = b.emitClassNew(holder, [carried(b, b.emitStringConst(""))]);
        b.emitClassSet(other, "held", carried(b, p));
        b.emitCall(irIntrinsicFuncRef("js.object.has"), [carried(b, other), carried(b, other)], I32);
        return value;
      },
    ],
    [
      "a read has another type than the value",
      (b, p) => b.emitUnary("i32.trunc_sat_f64_s", b.emitClassGet(p, "a", F64), I32),
    ],
  ])("stays where %s", (_, use) => {
    const fn = withPoint(use);
    const made = (each: IrFunction) => kinds(each).filter((kind) => kind === "class.new").length;
    expect(made(scalarizeInstances(fn))).toBe(made(fn));
  });

  it("stays where a string is stored, which no slot holds", () => {
    const text: IrType = { kind: "string" };
    const fields = [POINT.fields[0]!, { name: "a", type: text }];
    const shape: IrClassShape = { ...POINT, fields, constructorParams: [EXTERNREF, text] };
    const b = new IrFunctionBuilder(identities.next("text"), [I32], false, new AllocSiteRegistry());
    const [prototype, value] = [b.addParam("prototype", EXTERNREF), b.addParam("value", I32)];
    b.openBlock();
    b.emitClassSet(b.emitClassNew(shape, [prototype, b.emitStringConst("x")]), "a", b.emitStringConst("y"));
    b.terminate({ kind: "return", values: [value] });
    const fn = b.finish();
    expect(scalarizeInstances(fn)).toBe(fn);
  });

  it("stays in a function that suspends, and where making it runs a constructor", () => {
    const fn = withPoint((b, p) => b.emitClassGet(p, "a", I32));
    const suspended: IrFunction = { ...fn, funcKind: "generator" };
    expect(scalarizeInstances(suspended)).toBe(suspended);
    const target = irIntrinsicFuncRef("js.object.create-default");
    const blocks = fn.blocks.map((block) => ({
      ...block,
      instrs: block.instrs.map((instr) => (instr.kind === "class.new" ? { ...instr, target } : instr)),
    }));
    const constructed = { ...fn, blocks };
    expect(scalarizeInstances(constructed)).toBe(constructed);
  });

  it("goes through a reference of the kind that a variable holds", () => {
    const type: IrType = {
      kind: "val",
      val: { kind: "ref_null", typeIdx: 0 },
      typeRef: irClassTypeRef(POINT.classId, "Point"),
    };
    const fn = scalarizeInstances(withPoint((b, p) => b.emitRefIsNull(b.emitFrameHeld(carried(b, p), type))));
    expect(kinds(fn)).toEqual(["const"]);
  });

  it("leaves a test open where the object may be of a class below", () => {
    const b = new IrFunctionBuilder(identities.next("typed"), [I32], false, new AllocSiteRegistry());
    const parent = b.addParam("parent", { kind: "class", shape: PARENT });
    b.openBlock();
    b.terminate({ kind: "return", values: [b.emitClassInstanceOf(parent, POINT)] });
    const fn = b.finish();
    expect(scalarizeInstances(fn)).toBe(fn);
  });

  it("stays where it has no prototype, which stands for undefined", () => {
    const b = new IrFunctionBuilder(identities.next("absent"), [I32], false, new AllocSiteRegistry());
    b.openBlock();
    const nothing = b.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF);
    const made = b.emitClassNew(POINT, [nothing, b.emitConst({ kind: "i32", value: 1 }, I32)]);
    b.terminate({ kind: "return", values: [b.emitRefIsNull(b.emitCoerceToExternref(made))] });
    const fn = b.finish();
    expect(scalarizeInstances(fn)).toBe(fn);
  });
});

/** `read(o)` tests for `Point` and has much code behind the test, so that a copy of all of it is too large. */
function reader(steps = 20): IrFunction {
  const b = new IrFunctionBuilder(identities.next("read"), [I32], false, new AllocSiteRegistry());
  const object = b.addParam("o", EXTERNREF);
  b.openBlock();
  const general = () => {
    let sum = b.emitConst({ kind: "i32", value: 1 }, I32);
    for (let step = 0; step < steps; step++) sum = b.emitBinary("i32.add", sum, sum, I32);
    return sum;
  };
  const isPoint = b.emitClassInstanceOf(object, POINT);
  const found = b.emitIfElseValue(isPoint, () => b.emitClassGet(as(b, object, POINT), "a", I32), general, I32);
  b.terminate({ kind: "return", values: [found] });
  return b.finish();
}

describe("#9936 a function that tests for the class", () => {
  const calling = (callee: IrFunction, argument: (b: IrFunctionBuilder, p: IrValueId) => IrValueId) =>
    withPoint(
      (b, p) =>
        b.emitCall(
          { kind: "func", name: callee.name, binding: { kind: "unit", unitId: callee.unitId } },
          [argument(b, p)],
          I32,
        )!,
    );

  it("is copied without what is behind the test", () => {
    const callee = reader();
    const [copy, kept] = inlineSmall({ functions: [calling(callee, carried), callee] }).functions;
    expect(kinds(copy!)).toEqual(["class.new", "coerce.to_externref", "coerce.from_externref", "class.get"]);
    expect(kept).toBe(callee);
  });

  it("is copied so also where all of it would fit, but not into so many places", () => {
    const callee = reader(8);
    const callers = Array.from({ length: 21 }, () => calling(callee, carried));
    const { functions } = inlineSmall({ functions: [...callers, callee] });
    expect(functions.slice(0, -1).flatMap(kinds)).not.toContain("call");
  });

  it("is called with an object of which nothing is known", () => {
    const callee = reader();
    const [caller] = inlineSmall({ functions: [calling(callee, () => 0 as IrValueId), callee] }).functions;
    expect(kinds(caller!)).toContain("call");
  });
});

const HELPER = "interface Item { name: string; price: number; count: number; }";
const LOOP = `let total = 0;
  for (let i = 0; i < count; i++) total = (total + lineTotal({ name: "", price: i & 1023, count: 3 })) % 1000003;
  return total;`;

describe("#9936 programs", { timeout: 120_000 }, () => {
  it.each([
    ["of its own", ""],
    ["that the host calls, too", "export function outer(item: Item): number { return lineTotal(item); }"],
  ])("makes no object to hand numbers to a function %s", async (_, outer) => {
    const source = `${HELPER} function lineTotal(item: Item): number { return item.price * item.count; }
      ${outer} export function sum(count: number): number { ${LOOP} }`;
    const built = await compile(source, { emitWat: true, ir: true });
    expect(built.success).toBe(true);
    const loop = /\(func \$sum\b[\s\S]*?\n {2}\(/.exec(built.wat!)![0];
    expect(loop).toContain("loop");
    expect(loop).not.toMatch(/\bstruct\.new\b|\bcall\b/);
  });

  const PROGRAMS: Record<string, string> = {
    written: "const p = { a: n, b: 1 }; p.a = 5; p.b += n; return p.a + p.b;",
    loop: "let t = 0; for (let i = 0; i < 4; i++) { const p = { a: i, b: n }; if (i === 2) p.a = t; t += p.a * p.b; } return t;",
    nested: "const p = { a: n, r: { a: 2, b: n } }; return p.r.a + p.r.b + p.a;",
    aliases: "const p = { a: n, b: 1 }; const q = p; q.a = 7; return p.a + (p === q ? 1 : 0);",
    caught:
      "const p = { a: 1, b: 0 }; try { p.a = 2; if (n > 1) throw 1; p.a = 3; } catch (e) { return p.a; } return p.a * 10;",
    instance: "const p = new Pair(n, 2); return p.a + p.b + (p instanceof Pair ? 1 : 0);",
    subclass: "const p = new Triple(n); return read(p) + (p instanceof Pair ? 1 : 0) + p.c;",
    either: "const p = n > 1 ? { a: 1, b: 2 } : null; return p ? p.a + p.b : -1;",
    inherited: "Object.prototype.z = 5; const p = { a: 1 }; const r = p.z + p.a; delete Object.prototype.z; return r;",
    kept: "const p = { a: n, b: 2 }; last = p; p.a = 9; return last.a + read(p);",
  };
  it.each(["standalone", "linear"] as const)("agree with JavaScript on %s", async (target) => {
    const names = Object.keys(PROGRAMS);
    const source = `let last = null; class Pair { constructor(a, b) { this.a = a; this.b = b; } }
      class Triple extends Pair { constructor(a) { super(a, 4); this.c = a * 2; } }
      export function read(o) { return o.a * 2 + o.b; }
      ${Object.entries(PROGRAMS)
        .map(([name, body]) => `export function ${name}(n) { ${body} }`)
        .join("\n")}`;
    const entries = names.map((name) => ({ name, arity: 1 }));
    const build = await compilePreparedBenchmark(typedEntryProgram(source, entries), { target });
    if (!build.ok) throw new Error(build.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    const js = new Function(`${source.replaceAll("export ", "")} return { ${names} };`)();
    for (const name of names)
      for (const n of [0, 1, 4, 7.5])
        expect([name, n, (exports[name] as (n: number) => number)(n)]).toEqual([name, n, js[name](n)]);
  });
});
