// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10696 — an object that only carries numbers from one function to another is not created. The first half holds each
// condition on the IR, the second one compares whole programs with JS.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../src/ir/core/callable-bindings.js";
import {
  forEachInstrDeep,
  type IrBlockId,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../src/ir/core/nodes.js";
import { type IrClassShape, irVal, PROTOTYPE_SLOT } from "../src/ir/core/types.js";
import { deadCode } from "../src/ir/passes/dead-code.js";
import { failingInACall } from "../src/ir/passes/failing-code.js";
import { foldInstanceTests } from "../src/ir/passes/fold-instance-tests.js";
import { inlineBody } from "../src/ir/passes/inline-small.js";
import { scalarizeInstances } from "../src/ir/passes/scalar-instances.js";
import { spareObjects } from "../src/ir/passes/spare-objects.js";
import { verifyIrFunction } from "../src/ir/runtime/verify.js";
import { createTestIrClassId, createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

const identities = createTestIrFunctionIdentityFactory("issue-10696");
const EXTERNREF = irVal({ kind: "externref" });
const I32 = irVal({ kind: "i32" });
const POINT: IrClassShape = {
  classId: createTestIrClassId("Point"),
  className: "Point",
  fields: [
    { name: PROTOTYPE_SLOT, type: EXTERNREF },
    { name: "a", type: I32 },
  ],
  methods: [],
  constructorParams: [EXTERNREF, I32],
};

interface Code {
  readonly b: IrFunctionBuilder;
  readonly prototype: IrValueId;
  readonly value: IrValueId;
}

/** `function f(prototype, value) { return <what body answers>; }` */
function functionOf(body: (code: Code) => IrValueId, result = I32): IrFunction {
  const b = new IrFunctionBuilder(identities.next("f"), [result], false, new AllocSiteRegistry());
  const [prototype, value] = [b.addParam("prototype", EXTERNREF), b.addParam("value", I32)];
  b.openBlock();
  b.terminate({ kind: "return", values: [body({ b, prototype, value })] });
  return b.finish();
}

function instructions(fn: IrFunction): IrInstr[] {
  const all: IrInstr[] = [];
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, (instr) => all.push(instr));
  return all;
}
/** A callee of several blocks: `if (value) throw prototype; if (value) return new Point(1); return new Point(value);` */
function guarded(): IrFunction {
  const b = new IrFunctionBuilder(identities.next("guarded"), [EXTERNREF], false, new AllocSiteRegistry());
  const [prototype, value] = [b.addParam("prototype", EXTERNREF), b.addParam("value", I32)];
  const code = { b, prototype, value };
  const jump = (target: IrBlockId) => ({ target, args: [] });
  b.openBlock();
  const [failing, going, one, other] = [b.reserveBlockId(), b.reserveBlockId(), b.reserveBlockId(), b.reserveBlockId()];
  b.terminate({ kind: "br_if", condition: value, ifTrue: jump(failing), ifFalse: jump(going) });
  b.openReservedBlock(failing);
  const thrown = [prototype, prototype, prototype];
  b.emitCall(irIntrinsicFuncRef("js.object.get"), thrown, EXTERNREF);
  b.emitThrow(b.emitCall(irIntrinsicFuncRef("js.object.get"), thrown, EXTERNREF));
  b.terminate({ kind: "unreachable" });
  b.openReservedBlock(going);
  b.terminate({ kind: "br_if", condition: value, ifTrue: jump(one), ifFalse: jump(other) });
  for (const [block, start] of [
    [one, 1],
    [other, 2],
  ] as const) {
    b.openReservedBlock(block);
    const seed = b.emitConst({ kind: "i32", value: start }, I32);
    b.terminate({ kind: "return", values: [point(code, b.emitBinary("i32.add", value, seed, I32))] });
  }
  return b.finish();
}
const count = (fn: IrFunction, kind: IrInstr["kind"]) => instructions(fn).filter((instr) => instr.kind === kind).length;
const point = ({ b, prototype }: Code, value: IrValueId) =>
  b.emitCoerceToExternref(b.emitClassNew(POINT, [prototype, value]));
const as = (b: IrFunctionBuilder, value: IrValueId) => b.emitFrameHeld(value, { kind: "class", shape: POINT });
const read = (b: IrFunctionBuilder, value: IrValueId) => b.emitClassGet(as(b, value), "a", I32);
/** Runs code that the IR does not see. */
const say = (b: IrFunctionBuilder, value: IrValueId) =>
  b.emitRefIsNull(b.emitCall(irIntrinsicFuncRef("js.object.get"), [value, value, value], EXTERNREF));
const looping = (b: IrFunctionBuilder, condValue: IrValueId, body: () => void, postCond = false) =>
  b.emitWhileLoop({ cond: [], condValue, body: b.collectBodyInstrs(body), postCond });
const branch = (b: IrFunctionBuilder, cond: IrValueId, body: () => void) =>
  b.emitIfStmt({ cond, then: b.collectBodyInstrs(body), else: [] });

/** More code than `inline-small.ts` copies. */
function work(b: IrFunctionBuilder, value: IrValueId): IrValueId {
  let sum = value;
  for (let step = 0; step < 30; step++) sum = b.emitBinary("i32.add", sum, value, I32);
  return sum;
}

describe("#10696 a variable that holds new objects", () => {
  /** `let p = new Point(value); <rest>` where `write` and `current` access `p`. */
  const withVariable = (
    rest: (code: Code, write: (object: IrValueId) => void, current: () => IrValueId) => IrValueId,
  ) =>
    functionOf((code) => {
      const slot = code.b.declareSlot("p", { kind: "externref" });
      const write = (object: IrValueId) => code.b.emitSlotWrite(slot, object);
      write(point(code, code.value));
      return rest(code, write, () => code.b.emitSlotReadAs(slot, EXTERNREF));
    });

  it.each<[string, Parameters<typeof withVariable>[0]]>([
    ["is read", ({ b }, _, current) => read(b, current())],
    [
      "gets another one in a loop",
      (code, write, current) => {
        looping(code.b, code.value, () => write(point(code, read(code.b, current()))));
        return read(code.b, current());
      },
    ],
    [
      "gets one that is changed before",
      (code, write, current) => {
        const next = point(code, code.value);
        code.b.emitClassSet(as(code.b, next), "a", read(code.b, current()));
        write(next);
        return read(code.b, current());
      },
    ],
  ])("becomes one of numbers where it %s", (_, rest) => {
    const fn = scalarizeInstances(withVariable(rest));
    expect(count(fn, "class.new")).toBe(0);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("makes the object where the function answers it", () => {
    const before = functionOf((code) => {
      const slot = code.b.declareSlot("p", { kind: "externref" });
      code.b.emitSlotWrite(slot, point(code, code.value));
      looping(code.b, code.value, () => code.b.emitSlotWrite(slot, point(code, code.value)));
      return code.b.emitSlotReadAs(slot, EXTERNREF);
    }, EXTERNREF);
    const fn = scalarizeInstances(before);
    expect(count(fn, "class.new")).toBe(1);
    expect(fn.blocks[0]!.instrs.some(({ kind }) => kind === "class.new")).toBe(true);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it.each<[string, Parameters<typeof withVariable>[0]]>([
    [
      "is changed through the variable",
      ({ b, value }, _, current) => {
        b.emitClassSet(as(b, current()), "a", value);
        return read(b, current());
      },
    ],
    [
      "is changed after the write",
      (code, write, current) => {
        const next = point(code, code.value);
        write(next);
        code.b.emitClassSet(as(code.b, next), "a", code.value);
        return read(code.b, current());
      },
    ],
    [
      "is changed in the next pass of a loop",
      (code, write, current) => {
        const next = point(code, code.value);
        looping(code.b, code.value, () => {
          code.b.emitClassSet(as(code.b, next), "a", read(code.b, current()));
          write(next);
        });
        return read(code.b, current());
      },
    ],
    ["is handed on", ({ b }, _, current) => say(b, current())],
    [
      "is one of another class in one place",
      ({ b, prototype, value }, write, current) => {
        const shape = { ...POINT, classId: createTestIrClassId("Other") };
        branch(b, value, () => write(b.emitCoerceToExternref(b.emitClassNew(shape, [prototype, value]))));
        return b.emitRefIsNull(current());
      },
    ],
  ])("stays where the object %s", (_, rest) => {
    const fn = withVariable(rest);
    expect(count(scalarizeInstances(fn), "slot.write")).toBe(count(fn, "slot.write"));
  });

  it("stays where the condition of a `do … while` changes the object after the write", () => {
    const fn = withVariable((code, write, current) => {
      const { b, value } = code;
      let next!: IrValueId;
      const body = b.collectBodyInstrs(() => write((next = point(code, value))));
      let condValue!: IrValueId;
      const cond = b.collectBodyInstrs(() => {
        b.emitClassSet(as(b, next), "a", value);
        condValue = read(b, current());
      });
      b.emitWhileLoop({ cond, condValue, body, postCond: true });
      return read(b, current());
    });
    expect(count(scalarizeInstances(fn), "slot.write")).toBe(count(fn, "slot.write"));
  });

  it("stays where a read can come before the first object", () => {
    const fn = functionOf((code) => {
      const slot = code.b.declareSlot("p", { kind: "externref" });
      branch(code.b, code.value, () => code.b.emitSlotWrite(slot, point(code, code.value)));
      return code.b.emitRefIsNull(code.b.emitSlotReadAs(slot, EXTERNREF));
    });
    expect(count(scalarizeInstances(fn), "class.new")).toBe(1);
  });
});

describe("#10696 code that ends with a throw", () => {
  /** Throws an object that is read otherwise. `first` is the code in front of the throw. */
  const throwing = (first: (code: Code, object: IrValueId) => void) =>
    functionOf((code) => {
      const object = point(code, code.value);
      branch(code.b, code.value, () => {
        first(code, object);
        code.b.emitThrow(object);
      });
      return read(code.b, object);
    });
  /** Whether an object is made for every call. */
  const isAlwaysMade = (fn: IrFunction) => fn.blocks[0]!.instrs.some(({ kind }) => kind === "class.new");

  it("makes its own object", () => {
    const fn = scalarizeInstances(throwing(({ b }, object) => void say(b, object)));
    expect(isAlwaysMade(fn)).toBe(false);
    expect(count(fn, "class.new")).toBe(1);
    expect(verifyIrFunction(fn)).toEqual([]);
  });

  it("hands on the object that it makes itself", () => {
    const fn = functionOf((code) => {
      const { b, value } = code;
      branch(b, value, () => {
        const object = point(code, value);
        say(b, object);
        b.emitThrow(object);
      });
      return value;
    });
    expect(scalarizeInstances(fn)).toBe(fn);
  });

  it("needs the object of all where it can end without the throw", () => {
    const leaving = ({ b, value }: Code, object: IrValueId) => {
      say(b, object);
      branch(b, value, () => b.emitEarlyReturn(value));
    };
    expect(isAlwaysMade(scalarizeInstances(throwing(leaving)))).toBe(true);
  });

  it("needs the object of all where it can leave a loop without the throw", () => {
    const fn = functionOf((code) => {
      const { b, value } = code;
      const object = point(code, value);
      const loopLabel = b.freshLoopLabel();
      const body = b.collectBodyInstrs(() =>
        branch(b, value, () => {
          say(b, object);
          branch(b, value, () => b.emitBrLabel(loopLabel, "break"));
          b.emitThrow(object);
        }),
      );
      b.emitWhileLoop({ cond: [], condValue: value, body, loopLabel });
      return read(b, object);
    });
    expect(isAlwaysMade(scalarizeInstances(fn))).toBe(true);
  });

  it("needs the object of all where a `try` goes on after it", () => {
    const fn = functionOf((code) => {
      const { b, value } = code;
      const object = point(code, value);
      const body = b.collectBodyInstrs(() => branch(b, value, () => b.emitThrow(object)));
      b.emitTry({ body, catchClause: { payloadSlot: b.declareSlot("e", { kind: "externref" }), body: [] } });
      return read(b, object);
    });
    expect(isAlwaysMade(scalarizeInstances(fn))).toBe(true);
  });

  const fail = ({ b, value, prototype }: Code) =>
    branch(b, value, () => {
      say(b, prototype);
      say(b, prototype);
      b.emitThrow(prototype);
    });
  it.each<[string, boolean, (code: Code) => void]>([
    ["nothing", true, () => {}],
    [
      "the making of an object",
      true,
      (code) => code.b.emitClassSet(as(code.b, point(code, code.value)), "a", code.value),
    ],
    ["a call", false, ({ b, prototype }) => void say(b, prototype)],
    ["a write to another object", false, ({ b, prototype, value }) => b.emitClassSet(as(b, prototype), "a", value)],
  ])("is a call of the function in a copy that runs %s before: %s", (_, isCall, first) => {
    const fn = functionOf((code) => {
      first(code);
      fail(code);
      return code.value;
    });
    const calls = instructions(failingInACall(fn)).filter(
      (instr) => instr.kind === "call" && instr.target.name === fn.name,
    );
    expect(calls.length).toBe(isCall ? 1 : 0);
  });

  it("stays in a copy where an earlier pass of its loop changed something", () => {
    const fn = functionOf((code) => {
      looping(code.b, code.value, () => {
        fail(code);
        code.b.emitClassSet(as(code.b, code.prototype), "a", code.value);
      });
      return code.value;
    });
    expect(failingInACall(fn)).toBe(fn);
  });
});

describe("#10696 what goes with an object", () => {
  it.each([
    ["a cache that nobody reads", true, []],
    ["but not another branch", undefined, ["if"]],
  ] as const)("is the lookup that fills %s", (_, fillsCache, left) => {
    const fn = functionOf(({ b, prototype, value }) => {
      const make = () => {
        b.emitClassSet(as(b, prototype), "a", value);
        return prototype;
      };
      b.emitIfElseValue(value, () => prototype, make, EXTERNREF, undefined, fillsCache);
      return value;
    });
    expect(deadCode(fn).blocks[0]!.instrs.map(({ kind }) => kind)).toEqual(left);
  });

  it.each([
    ["is no question for a new object", false, []],
    ["stays one for an object that stands for undefined", true, ["unary"]],
  ] as const)("the test of its prototype %s", (_, isAbsent, left) => {
    const fn = functionOf(({ b, prototype, value }) => {
      const none = isAbsent ? b.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF) : prototype;
      const object = b.emitClassNew(POINT, [none, value]);
      return b.emitRefIsNull(b.emitClassGet(object, PROTOTYPE_SLOT, EXTERNREF));
    });
    const tests = instructions(foldInstanceTests(fn)).filter(({ kind }) => kind === "unary");
    expect(tests.map(({ kind }) => kind)).toEqual(left);
  });
});

describe("#10696 calls", () => {
  const call = (b: IrFunctionBuilder, callee: IrFunction, args: readonly IrValueId[]) =>
    b.emitCall(irUnitFuncRef(callee), args, callee.resultTypes[0]!);
  const spared = (caller: IrFunction, ...callees: IrFunction[]) => {
    const [made] = spareObjects([caller, ...callees]);
    expect(verifyIrFunction(made!)).toEqual([]);
    return made!;
  };
  const making = functionOf((code) => point(code, work(code.b, code.value)), EXTERNREF);
  const reading = functionOf(({ b, prototype }) => work(b, read(b, prototype)));
  const sum = functionOf(({ b, value }) => work(b, value));

  it("are copied for an object that one makes and another one reads", () => {
    const caller = functionOf(({ b, prototype, value }) => {
      const object = call(b, making, [prototype, value]);
      return call(b, reading, [object, value]);
    });
    const made = spared(caller, making, reading);
    expect([count(made, "call"), count(made, "class.new")]).toEqual([0, 0]);
  });

  it("can have a copy of a function with blocks, one of which throws", () => {
    const callee = guarded();
    const copied = inlineBody(callee, 1, 110, true, failingInACall)!;
    expect(verifyIrFunction(copied.fn)).toEqual([]);
    const { then } = copied.instrs.find((instr) => instr.kind === "if.stmt")!;
    expect(then.map(({ kind }) => kind)).toEqual(["call", "const", "throw"]);
  });

  it("stay in code that throws, and where the callee changes the object of a variable", () => {
    const throwing = functionOf(({ b, prototype, value }) => {
      branch(b, value, () =>
        b.emitThrow(
          b.emitCoerceToExternref(b.emitClassNew(POINT, [prototype, read(b, call(b, making, [prototype, value]))])),
        ),
      );
      return value;
    });
    expect(spared(throwing, making)).toBe(throwing);
    const late = functionOf((code) => {
      const slot = code.b.declareSlot("p", { kind: "externref" });
      code.b.emitSlotWrite(slot, call(code.b, making, [code.prototype, code.value]));
      branch(code.b, code.value, () => {
        const object = code.b.emitSlotReadAs(slot, EXTERNREF);
        call(code.b, reading, [object, code.value]);
        code.b.emitThrow(object);
      });
      return code.value;
    });
    expect(spared(late, making, reading)).toBe(late);
    const changing = functionOf(({ b, prototype, value }) => {
      b.emitClassSet(as(b, prototype), "a", value);
      return work(b, value);
    });
    const caller = functionOf((code) => {
      const slot = code.b.declareSlot("p", { kind: "externref" });
      code.b.emitSlotWrite(slot, point(code, code.value));
      return call(code.b, changing, [code.b.emitSlotReadAs(slot, EXTERNREF), code.value]);
    });
    expect(spared(caller, changing)).toBe(caller);
  });

  it("stay where they spare no object", () => {
    const caller = functionOf(({ b, prototype, value }) => call(b, sum, [prototype, value]));
    expect(spared(caller, sum)).toBe(caller);
    const giving = functionOf(({ b, prototype, value }) => say(b, call(b, making, [prototype, value])));
    expect(spared(giving, making)).toBe(giving);
  });

  it.each([
    ["is written first", true],
    ["can be read first", false],
  ])("are copied into a loop if a variable of theirs %s: %s", (_, isWritten) => {
    const counting = functionOf((code) => {
      const { b, value } = code;
      const slot = b.declareSlot("n", { kind: "i32" });
      if (isWritten) b.emitSlotWrite(slot, value);
      const before = b.emitSlotReadAs(slot, I32);
      b.emitSlotWrite(slot, value);
      return point(code, work(b, before));
    }, EXTERNREF);
    const caller = functionOf(({ b, prototype, value }) => {
      const last = b.declareSlot("last", { kind: "i32" });
      looping(b, value, () => b.emitSlotWrite(last, read(b, call(b, counting, [prototype, value]))));
      return b.emitSlotReadAs(last, I32);
    });
    expect(count(spared(caller, counting), "call")).toBe(isWritten ? 0 : 1);
  });

  it("stay where the function would grow too much", () => {
    const caller = functionOf(({ b, prototype, value }) => {
      let last = value;
      for (let step = 0; step < 100; step++) last = read(b, call(b, making, [prototype, last]));
      return last;
    });
    const calls = count(spared(caller, making), "call");
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThan(100);
  });
});

const VECTORS = `
  let last = null;
  function Fail(v) { this.x = v ? v.x : -1; }
  function V(x, y) { this.x = 0; this.y = 0; this.set(x, y); }
  V.prototype.set = function (x, y) { this.x = x || 0; this.y = y || 0; };
  V.prototype.dot = function (o) { return this.x * o.x + this.y * o.y; };
  V.add = function (a, b) { if (!b) throw new Fail(a); return new V(a.x + b.x, a.y + b.y); };
  V.scale = function (a, k) { return new V(a.x * k, a.y * k); };
  V.unit = function (a) { const l = Math.sqrt(a.dot(a)); return l === 0 ? a : V.scale(a, 1 / l); };
  V.part = function (a) { if (a.x > 9) { throw 1; } if (a.x > 2) return null; return new V(a.x, 1); };
  V.bump = function (a) { a.x += 1; return a; };`;
const PROGRAMS: Record<string, string> = {
  guarded:
    "let h = 0; for (let i = 0; i < 3; i++) { const v = V.part(new V(i + n / 4, 1)); h += v ? v.x : 3; } return h;",
  chain: "const a = new V(n, 1), b = new V(2, n); return V.add(V.scale(a, 3), b).dot(V.add(a, V.scale(b, 2)));",
  gathered:
    "let c = new V(0, 0); for (let i = 0; i < 5; i++) c = V.add(c, V.scale(new V(i, n), 0.5)); return c.dot(c);",
  branches:
    "let c = new V(n, 1); if (n > 1) c = V.scale(c, 2); else if (n > 0) c = V.add(c, c); return c.x * 10 + c.y;",
  either: "const a = new V(n, 0), u = V.unit(a); return (u === a ? 100 : 0) + u.x;",
  aliased: "let c = new V(n, 1); const d = c; V.bump(d); return c.x * 10 + (c === d ? 1 : 0);",
  replaced:
    "let c = new V(n, 1); const d = c; c = V.scale(c, 2); V.bump(c); return c.x * 10 + d.x + (c === d ? 1 : 0);",
  passed: "let c = new V(1, 1), d = new V(n, 1); for (let i = 0; i < 3; i++) { d.x += 1; c = d; } return c.x + d.x;",
  kept: "const c = V.add(new V(n, 1), new V(1, 1)); last = c; V.bump(c); return last.x;",
  thrown:
    "try { return V.add(new V(n, 1), n > 1 ? null : new V(1, 1)).x; } catch (e) { return e instanceof Fail ? e.x + 50 : -1; }",
  caught:
    "let c = new V(1, 1); try { c = V.scale(c, 4); if (n > 1) throw c; c = V.add(c, c); } catch (e) { V.bump(e); } return c.x;",
};
describe("#10696 programs", { timeout: 120_000 }, () => {
  const build = async (target: "standalone" | "linear") => {
    const names = Object.keys(PROGRAMS);
    const source = `${VECTORS}\n${names.map((name) => `export function ${name}(n) { ${PROGRAMS[name]} }`).join("\n")}`;
    const entries = names.map((name) => ({ name, arity: 1 }));
    const built = await compilePreparedBenchmark(typedEntryProgram(source, entries), { target });
    if (!built.ok) throw new Error(built.error);
    const js = new Function(`${source.replaceAll("export ", "")} return { ${names} };`)();
    return { names, js, binary: built.binary as BufferSource };
  };

  it.each(["standalone", "linear"] as const)("agree with JavaScript on %s", async (target) => {
    const { names, js, binary } = await build(target);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary));
    (exports.__module_init as (() => void) | undefined)?.();
    for (const name of names)
      for (const n of [0, 1, 4, 7.5])
        expect([name, n, (exports[name] as (n: number) => number)(n)]).toEqual([name, n, js[name](n)]);
  });
});
