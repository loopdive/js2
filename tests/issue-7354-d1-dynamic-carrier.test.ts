// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7354 slice D1 — the dynamic value on the Prepared standalone path. An explicitly annotated `any` parameter or
// result is the logical dynamic value; the dynamic-value legalization rewrites box/unbox/tag.test/dyn.* into the
// semantic intrinsics the Prepared backend binds (`js.number.*`, `js.boolean.box`, `js.extern.is_undefined`,
// `js.value.*`) and carries the value physically as `externref`. Every other dynamic operation, and every flow of a
// dynamic value into a typed position without a conversion the source wrote, refuses by name.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as gc from "../src/codegen/index.js";
import * as linear from "../src/codegen-linear/index.js";
import { selectNativeDynamicValues } from "../src/backend/wasmgc/resources/native-dynamic-values.js";
import { irRuntimeFuncRef } from "../src/ir/core/callable-bindings.js";
import type { IrFunction, IrInstr, IrInstrIntrinsic } from "../src/ir/core/nodes.js";
import type { IrType } from "../src/ir/core/types.js";
import { DynamicValueGap, legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { dynamicValuePolicyMismatch } from "../src/ir/runtime/dynamic-value-callables.js";
import { JS_TAG_IDS } from "../src/ir/runtime/js-tag-domain.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import {
  compile,
  requiredPreparedEmission,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { yieldToRpc } from "./helpers/prepared-node-agreement.js";

const legalize = (fn: IrFunction): IrFunction => legalizeDynamicValues(fn, new AllocSiteRegistry());

const options = (target: "standalone" | "gc"): Test262CompileOptions =>
  ({
    wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
    backend: "wasmgc",
    target,
    fileName: "entry.ts",
    sourceMap: false,
    optimize: false,
    emitWat: false,
  }) as Test262CompileOptions;

afterEach(() => vi.restoreAllMocks());

const messages = (result: { errors: readonly { message: string }[] }) => result.errors.map((error) => error.message);

const ID = "function id(v: any): any {\n  return v;\n}\n";
const main = (body: string) => `${ID}export function main(): number {\n  ${body}\n}\n`;

async function run(source: string): Promise<number> {
  for (const spy of [vi.spyOn(gc, "generateModule"), vi.spyOn(linear, "generateLinearModule")])
    spy.mockImplementation(() => {
      throw new Error("strict request entered a direct generator");
    });
  await yieldToRpc();
  const result = await compile(source, options("standalone"));
  expect(messages(result)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  return (instantiatePreparedArtifact(result).instance.exports.main as () => number)();
}

/**
 * The name the path refuses `source` by. (#7354 U) Compiled without abort bodies: under them a refusal inside `main`
 * becomes main's abort body, and these cases are about the name of the refusal.
 */
async function refusal(source: string, target: "standalone" | "gc" = "standalone"): Promise<string> {
  const result = await compile(source, options(target), undefined, "refuse");
  expect(result.success).toBe(false);
  return messages(result).join("\n");
}

describe("#7354 D1 — the dynamic value on the Prepared standalone path", () => {
  it("passes a number, a boolean and undefined through `any` and compares them strictly", async () => {
    const body = `const n: any = id(41);
      const b: any = id(true);
      const u: any = id(undefined);
      let r = 0;
      if (n === 41) r += 2;
      if (b === true) r += 8;
      if (u === undefined) r += 16;
      if (n !== b) r += 64;
      return r;`;
    expect(await run(main(body))).toBe(90);
  });

  // Every ordered pair of admitted values, both sides dynamic (`js.value.strict_eq`) and, negated, against a typed
  // right side boxed at the comparison: the answer is JavaScript's `===` bit for bit.
  const VALUES = ["1", "-0", "0", "0 / 0", "1.5", "true", "false", "undefined"] as const;
  const jsValue = (text: string): unknown => new Function(`return ${text};`)();
  it.each([
    ["===", (a: string, b: string) => `id(${a}) === id(${b})`, (a: unknown, b: unknown) => a === b],
    ["!==", (a: string, b: string) => `id(${a}) !== ${b}`, (a: unknown, b: unknown) => a !== b],
  ])("answers %s over every pair of numbers, booleans and undefined like JavaScript", async (_, spell, js) => {
    const pairs = VALUES.flatMap((a) => VALUES.map((b) => [a, b] as const));
    // Two programs of half the pairs each keep every bit an exact f64 integer.
    for (const half of [pairs.slice(0, 32), pairs.slice(32)]) {
      const body = half.map(([a, b], bit) => `if (${spell(a, b)}) r += ${2 ** bit};`).join("\n  ");
      const expected = half.reduce((sum, [a, b], bit) => sum + (js(jsValue(a), jsValue(b)) ? 2 ** bit : 0), 0);
      expect(await run(main(`let r = 0;\n  ${body}\n  return r;`))).toBe(expected);
    }
  });

  it("compares a dynamic operand with numbers without coercing it", async () => {
    const source = `${ID}function score(v) {
      return (v === 1 ? 1 : 0) + (0 === v ? 2 : 0) + (v !== 0 / 0 ? 4 : 0);
    }
    export function main(): number {
      const o = { valueOf: function () { throw new TypeError("coerced"); } };
      return score(id(1)) + score(id(-0)) + score(id("1")) + score(id(true)) + score(id(null)) + score(id(o));
    }`;
    expect(await run(source)).toBe(27);
  });

  it("calls one helper with three tags and tests each one", async () => {
    const source = `${ID}function tagOf(v: any): number {
      if (v === undefined) return 1;
      if (v === true || v === false) return 4;
      return 3;
    }
    export function main(): number {
      return tagOf(id(1.5)) * 100 + tagOf(true) * 10 + tagOf(undefined);
    }`;
    expect(await run(source)).toBe(341);
  });

  it("converts the dynamic value to a number where the source writes the conversion", async () => {
    const source = `function dbl(v: any): number {
      return v * 2;
    }
    function f(n: number): number { return n; }
    export function main(): number {
      return dbl(20) + dbl(true) + (dbl(undefined) !== dbl(undefined) ? 100 : 0) + f(+dbl(1)) * 1000;
    }`;
    expect(await run(source)).toBe(2142);
  });

  it("carries a dynamic value through a branch join and a conditional", async () => {
    const body = `const c = 1 > 0;
      let x: any = id(1);
      if (c) x = id(true);
      const y: any = c ? id(undefined) : id(2);
      return (x === true ? 1 : 0) + (y === undefined ? 2 : 0);`;
    expect(await run(main(body))).toBe(3);
  });

  // (#7354 O1, O3) The literal is an ordinary object holding the dynamic value; the read boxes the object it holds
  // onto the carrier, admitted by its producer (`carrierKindOf`), and takes slice O's member read.
  it("reads a dynamic object field back as the dynamic value", async () => {
    expect(await run(main("const o = { a: id(1) }; return o.a === 1 ? 1 : 0;"))).toBe(1);
    expect(await run(main("const o = { a: id(1) }; return o.a === 2 ? 1 : 0;"))).toBe(0);
  }, 180_000);

  const flow = (type: string, site: string) => `a dynamic value flows into ${type} without a conversion (${site})`;
  // (#7354 P) An untyped parameter is the dynamic value, never a propagated number, so the result of `id` is
  // dynamic too and reaches a number only through an explicit ToNumber.
  it("returns an untyped parameter as the dynamic value, which ToNumber turns back into a number", async () => {
    expect(await run("function id(x) { return x; }\nexport function main(): number { return id(3) * 1 + 1; }")).toBe(4);
  });

  // (#7354 P) An untyped parameter is dynamic on this lane, so `h` takes a typed one to stay a typed declaration.
  it("runs the flow rule only on a declaration that lowered a dynamic value", async () => {
    const source = `${ID}function h(x: number) { return x + 1; }
    function t(): number { return id(1) === 1 ? 10 : 0; }
    export function main(): number { const n: number = h(2); return n + t(); }`;
    expect(await run(source)).toBe(13);
  });

  // (#7354 P) This was a known gap: a checker `any` the IR typed concretely (an untyped parameter with a propagated
  // number type) beside a dynamic value refused. Since P no untyped parameter is typed concretely on this lane, so
  // the same declaration runs (node: 13).
  it("runs a typed value beside a dynamic value in one declaration", async () => {
    const source = `${ID}function h(x: number) { return x + 1; }
    export function main(): number { const n: number = h(2); return n + (id(1) === 1 ? 10 : 0); }`;
    expect(await run(source)).toBe(13);
  });

  // (#8049) The exported entry's number signature is the host's: it converts a returned dynamic value with ToNumber at
  // that boundary (a string too), directly or (#7687) through an unannotated local stored the dynamic value.
  it("converts a dynamic value returned through the entry's number signature with ToNumber", async () => {
    expect(await run(main("return id(3);"))).toBe(3);
    expect(await run(main('return id("4");'))).toBe(4);
    expect(await run(main("let n = 0; n = id(1); return n;"))).toBe(1);
  });

  it("legalizes a program whose only `any` contract is a result", async () => {
    expect(
      await run("function one(): any { return 1; }\nexport function main(): number { return one() === 1 ? 1 : 0; }"),
    ).toBe(1);
  });

  it.each([
    // The one rule: an `any` expression whose contextual type is not `any` crosses into that type with no
    // conversion the source wrote, and the Prepared path has no checked unbox yet.
    ["a typed result", "function f(v: any): number { return v; }\n", "return f(3);", flow("number", "ReturnStatement")],
    [
      "a typed result in a branch",
      "function f(c: boolean, v: any): number { if (c) return v; return 2; }\n",
      "return f(true, 3);",
      flow("number", "ReturnStatement"),
    ],
    [
      "a number parameter",
      "function f(n: number): number { return n; }\n",
      "return f(id(true));",
      flow("number", "CallExpression"),
    ],
    // The other typed positions already refuse while lowering, each by its own name.
    [
      "a boolean parameter",
      "function f(b: boolean): number { return b ? 1 : 0; }\n",
      "return f(id(true));",
      "arg 0 of call to f is dynamic, expected i32",
    ],
    [
      "a typed local",
      "",
      "const n: number = id(1); return n;",
      "local 'n' annotated as f64 but initializer is dynamic",
    ],
    [
      "a typed local through a conditional",
      "",
      "const n: number = 1 > 0 ? id(1) : 2; return n;",
      // (#7686) The conditional joins on the carrier; the refusal is the typed binding's.
      "local 'n' annotated as f64 but initializer is dynamic",
    ],
    [
      "a typed literal property",
      "",
      "const o: { a: number } = { a: id(1) }; return o.a;",
      // (#7354 O1) The literal is an ordinary object now; the annotated binding is a typed position.
      flow("{ a: number; }", "VariableDeclaration"),
    ],
    ["a typed array element", "", "const a: number[] = [id(1)]; return a[0];", "resolver cannot register vec"],
  ])("refuses a dynamic value flowing into %s", async (_label, helper, body, expected) => {
    expect(await refusal(`${ID}${helper}export function main(): number {\n  ${body}\n}\n`)).toContain(expected);
  });

  it.each([
    // (#7354 L0a) Loose equality is expressed now (tests/issue-7354-l0a-loose-equality.test.ts).
    // (#7354 T) The null tag test and ToBoolean are expressed now (tests/issue-7354-t-truthiness-null.test.ts).
    // (#7354 Str2-c) Dynamic `+` is expressed now (tests/issue-7354-str2c-dynamic-add.test.ts).
    // (#7354 Str) The property key enters the dynamic value as a string now; the member read itself has no intrinsic.
    // (#7354 O4) A member read with a constant key is expressed now (tests/issue-7354-o4-member-read.test.ts).
    // (#7579) A computed member read is expressed now (tests/issue-7579-array-literals.test.ts).
    // (#7354 Ty, Str2) A typeof comparison and a typeof value are expressed now
    // (tests/issue-7354-ty-typeof-comparisons.test.ts, tests/issue-7354-str2-to-string.test.ts).
    ["`**`", "return id(2) ** 3;", "'**' on a dynamic operand"],
    ["`**` on the right", "return 2 ** id(3);", "'**' on a dynamic operand"],
    // (#7354 L0b) A value-position update is expressed now (tests/issue-7354-l0b-expressions.test.ts).
    // (#7354 X) A thrown dynamic value is expressed now (tests/issue-7354-x-dynamic-throw.test.ts).
    // (#7354 O1, O3) A dynamic object field is read back as the dynamic value (the test below this table).
  ])("refuses %s by name", async (_label, body, expected) => {
    expect(await refusal(`${ID}export function main(): number {\n  ${body}\n}\n`)).toContain(expected);
  });

  // (#7833) On the standalone carrier-export projection no host calls an exported `any` contract: its export is its
  // function value, a global, while a numeric `main` keeps its direct export and calls `f` directly.
  it("exports an `any` contract as its function value", async () => {
    const source =
      "export function f(v: any): any { return v; }\n" +
      "export function main(): number { return f(1) === 1 ? 1 : 0; }\n" +
      "var c = 0;\nif (c !== 0) throw 1;\n";
    expect(await run(source)).toBe(1);
    await yieldToRpc();
    const exports = WebAssembly.Module.exports(
      new WebAssembly.Module((await compile(source, options("standalone"))).binary),
    );
    expect(exports).toEqual(
      expect.arrayContaining([
        { name: "f", kind: "global" },
        { name: "main", kind: "function" },
      ]),
    );
  });

  // (#7354 P) An inferred `any` result that the body returns is the dynamic value too.
  it("returns an inferred `any` result as the dynamic value", async () => {
    expect(
      await run("function f(v: any) { return v; }\nexport function main(): number { return f(1) === 1 ? 1 : 0; }"),
    ).toBe(1);
  });

  it("keeps the dynamic carrier off the gc target", async () => {
    expect(await refusal(main("return id(1) === 1 ? 1 : 0;"), "gc")).toContain("unsupported type in Phase 1 (id)");
  });
});

describe("#7354 D1 — the legalization pass", () => {
  const dynamic = { kind: "dynamic" } as const;
  const f64 = { kind: "val", val: { kind: "f64" } } as const;
  const i32 = { kind: "val", val: { kind: "i32" } } as const;
  const union = { kind: "union", members: [{ kind: "f64" }, { kind: "i32" }] } as unknown as IrType;
  const fn = (instrs: readonly IrInstr[], params: readonly IrType[] = [dynamic]): IrFunction =>
    ({
      unitId: "ir-unit:test",
      name: "f",
      params: params.map((type, value) => ({ value, type, name: `p${value}` })),
      resultTypes: [f64],
      blocks: [{ id: 0, blockArgs: [], blockArgTypes: [], instrs, terminator: { kind: "return", values: [1] } }],
      exported: false,
      valueCount: 3,
    }) as unknown as IrFunction;
  const one = (instr: object, params?: readonly IrType[]) =>
    legalize(fn([instr as unknown as IrInstr], params)).blocks[0]!.instrs[0];

  it("rewrites a proven number unbox and the dynamic parameter to the externref carrier", () => {
    const unbox = { kind: "unbox", value: 0, tagId: JS_TAG_IDS.NumberF64, result: 1, resultType: f64 };
    const out = legalize(fn([unbox as unknown as IrInstr]));
    expect(out.params[0]!.type).toEqual({ kind: "val", val: { kind: "externref" } });
    expect(out.blocks[0]!.instrs[0]).toMatchObject({ kind: "intrinsic", id: "js.number.unbox", args: [0] });
  });

  it("lowers strict equality against a number box to a guarded f64 comparison", () => {
    const box: IrInstr = { kind: "box", value: 1, toType: dynamic, result: 2, resultType: dynamic };
    const eq: IrInstr = { kind: "dyn.eq", lhs: 0, rhs: 2, loose: false, negate: false, result: 3, resultType: i32 };
    const { blocks } = legalize({ ...fn([box, eq], [dynamic, f64]), valueCount: 4 });
    expect(blocks[0]!.instrs.slice(1)).toMatchObject([
      { kind: "intrinsic", id: "js.value.is_number", args: [0] },
      {
        kind: "if",
        then: [
          { kind: "intrinsic", id: "js.number.unbox", args: [0] },
          { kind: "binary", op: "f64.eq", lhs: 1 },
        ],
        else: [{ kind: "const", value: { kind: "bool", value: false } }],
        result: 3,
      },
    ]);
    const both = legalize({ ...fn([box, { ...eq, lhs: 2 }], [dynamic, f64]), valueCount: 4 });
    expect(both.blocks[0]!.instrs.slice(1)).toMatchObject([
      { kind: "binary", op: "f64.eq", lhs: 1, rhs: 1, result: 3 },
    ]);
  });

  it.each([true, false])("preserves operand order in a guarded f64 ordering (known left: %s)", (knownLeft) => {
    const box: IrInstr = { kind: "box", value: 1, toType: dynamic, result: 2, resultType: dynamic };
    const lt: IrInstr = {
      kind: "call",
      target: irRuntimeFuncRef("__ir_dyn_lt"),
      args: knownLeft ? [2, 0] : [0, 2],
      result: 3,
      resultType: i32,
    };
    const out = legalize({ ...fn([box, lt], [dynamic, f64]), valueCount: 4 }).blocks[0]!.instrs;
    expect(out[1]).toMatchObject({ kind: "intrinsic", id: "js.value.is_number", args: [0] });
    const guard = out[2];
    if (guard?.kind !== "if") throw new Error("expected Number guard");
    expect(guard.then).toMatchObject([
      { kind: "intrinsic", id: "js.number.unbox", args: [0] },
      {
        kind: "binary",
        op: "f64.lt",
        lhs: knownLeft ? 1 : guard.then[0]!.result,
        rhs: knownLeft ? guard.then[0]!.result : 1,
      },
    ]);
    expect(guard.else.length).toBeGreaterThan(0);
  });

  it("compares the two original f64 values when both operands are number boxes", () => {
    const box = (value: number, result: number): IrInstr => ({
      kind: "box",
      value,
      toType: dynamic,
      result,
      resultType: dynamic,
    });
    const lt: IrInstr = {
      kind: "call",
      target: irRuntimeFuncRef("__ir_dyn_lt"),
      args: [3, 2],
      result: 4,
      resultType: i32,
    };
    const out = legalize({ ...fn([box(0, 2), box(1, 3), lt], [f64, f64]), valueCount: 5 });
    expect(out.blocks[0]!.instrs.slice(2)).toMatchObject([{ kind: "binary", op: "f64.lt", lhs: 1, rhs: 0, result: 4 }]);
  });

  // (#7354 Str) A string is admitted now (its box is the externref that wraps it); an object still is not.
  it("refuses to box a value outside the admitted set (an object)", () => {
    const box = { kind: "box", value: 1, toType: dynamic, result: 2, resultType: dynamic };
    expect(() => one(box, [dynamic, { kind: "object", shape: { fields: [] } } as unknown as IrType])).toThrow(
      new DynamicValueGap("dynamic operation box of a non-primitive value has no Prepared intrinsic"),
    );
  });

  it.each([
    ["a Boolean unbox", { kind: "unbox", value: 0, tagId: JS_TAG_IDS.Boolean, result: 1, resultType: i32 }, "unbox"],
    [
      "a number tag test",
      { kind: "tag.test", value: 0, tagId: JS_TAG_IDS.NumberF64, result: 1, resultType: i32 },
      "tag",
    ],
  ])("refuses %s, which has no source producer here", (_label, instr, name) => {
    expect(() => one(instr)).toThrow(DynamicValueGap);
    expect(() => one(instr)).toThrow(name);
  });

  // (#7354 O1) The carrier is the native value an ordinary object's property stores, so the coercion keeps.
  it("keeps a dynamic externref coercion", () => {
    const coerce = { kind: "coerce.to_externref", value: 0, result: 1, resultType: dynamic };
    expect(one(coerce)).toEqual({ ...coerce, resultType: { kind: "val", val: { kind: "externref" } } });
  });

  // Operations on non-dynamic values inside a function that has a dynamic one stay exactly as they were.
  it.each([
    ["a box into a union", { kind: "box", value: 1, toType: union, result: 2, resultType: union }],
    ["a union unbox", { kind: "unbox", value: 1, tag: { kind: "f64" }, result: 2, resultType: f64 }],
    ["a union tag test", { kind: "tag.test", value: 1, tag: { kind: "f64" }, result: 2, resultType: i32 }],
    ["an externref coercion of a number", { kind: "coerce.to_externref", value: 1, result: 2, resultType: f64 }],
    [
      "an undeclared runtime call without a dynamic operand",
      { kind: "call", target: irRuntimeFuncRef("__probe_helper"), args: [1], result: 2, resultType: f64 },
    ],
  ])("leaves %s unchanged", (_label, instr) => {
    expect(one(instr, [dynamic, union])).toBe(instr);
  });

  it("carries a dynamic block argument as the externref carrier", () => {
    const input = fn([], [dynamic]);
    const joined = { ...input, blocks: [{ ...input.blocks[0]!, blockArgs: [2], blockArgTypes: [dynamic] }] };
    expect(legalize(joined as IrFunction).blocks[0]!.blockArgTypes).toEqual([
      { kind: "val", val: { kind: "externref" } },
    ]);
  });

  it("refuses a dynamic type left inside a composite type", () => {
    const vec = { kind: "vec", element: dynamic, nullable: false } as unknown as IrType;
    expect(() => legalize(fn([], [dynamic, vec]))).toThrow(
      new DynamicValueGap("dynamic operation on a value of composite type has no Prepared intrinsic"),
    );
  });

  it("returns a function without a dynamic value unchanged", () => {
    const input = fn([], [f64]);
    expect(legalize(input)).toBe(input);
  });
});

describe("#7354 D1 — the native dynamic-value resources", () => {
  const probe = (binding: "runtime" | "host") =>
    ({
      kind: "intrinsic",
      id: "js.extern.is_undefined",
      provider: {
        kind: "callable",
        target: binding === "runtime" ? irRuntimeFuncRef("__extern_is_undefined") : { binding: { kind: "import" } },
      },
    }) as unknown as IrInstrIntrinsic;

  const NO_REALM_DEMAND = { toBoolean: false, bigInts: false, undefinedValue: false };
  it("reserves the `undefined` probe only when the manifest bound it to the native function", () => {
    // (#7354 Str) A carried string selects strict equality's string arm only together with strict equality.
    expect(selectNativeDynamicValues([probe("host")], true, NO_REALM_DEMAND)).toBeUndefined();
    expect(selectNativeDynamicValues([probe("runtime")], true, NO_REALM_DEMAND)).toEqual({
      strictEq: false,
      strictEqStrings: false,
      stringCompare: false,
      toBoolean: false,
      undefinedValue: false,
      isUndefined: true,
      isString: false,
      asString: false,
      isFunction: false,
      unsupported: false,
      unsupportedAt: false,
      bigInts: false,
    });
  });

  it("admits the js.value family only on standalone WasmGC", () => {
    expect(dynamicValuePolicyMismatch("js.value.strict_eq", { backend: "wasmgc", target: "standalone" } as never)).toBe(
      undefined,
    );
    expect(dynamicValuePolicyMismatch("js.value.strict_eq", { backend: "wasmgc", target: "host" } as never)).toBe(
      "js.value.strict_eq requires standalone WasmGC",
    );
    expect(dynamicValuePolicyMismatch("js.number.box", { backend: "wasmgc", target: "host" } as never)).toBe(undefined);
  });
});
