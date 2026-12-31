// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#2916) `instanceof` / `Object.prototype.isPrototypeOf` must not leak a host
 * import under `--target standalone`.
 *
 * Two `env::` imports gated 19 ≤ES5 files on the 2026-08-07 standalone baseline,
 * each as the file's SOLE host import:
 *   - `env::__instanceof_check` (10 files, all `language/expressions/instanceof/`)
 *   - `env::Object_isPrototypeOf` (9 files)
 * A host-free binary cannot satisfy either, so the module does not instantiate
 * and the #2961 leak guard refuses the test.
 *
 * Every case below asserts BOTH halves of the contract:
 *   1. the ANSWER is right (or throws the right error), and
 *   2. the binary carries NO imports — a right answer that still leaks is still
 *      refused, so the import count is part of the contract.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

interface Outcome {
  result: number;
  imports: string[];
}

/** Compile a standalone SCRIPT, run `__module_init`, read `result`. */
async function run(body: string): Promise<Outcome> {
  const source = `var result = -1;\n${body}\nexport function test(): number { return result as number; }\n`;
  const compiled = await compile(source, {
    allowJs: true,
    fileName: "es5-standalone-instanceof.ts",
    skipSemanticDiagnostics: true,
    target: "standalone",
    deferTopLevelInit: true,
  });
  expect(compiled.success, compiled.errors.map((e) => e.message).join("; ")).toBe(true);
  const imports = (compiled.imports ?? []).map((i: unknown) =>
    typeof i === "string" ? i : `${(i as { module: string }).module}::${(i as { name: string }).name}`,
  );
  const { instance } = await WebAssembly.instantiate(compiled.binary, {});
  (instance.exports as Record<string, unknown> & { __module_init?: () => void }).__module_init?.();
  const result = (instance.exports as Record<string, () => number>).test();
  return { result, imports };
}

describe("#2916 — host-free instanceof in standalone", () => {
  it("throws a catchable TypeError when the RHS is a non-callable object (§7.3.20 step 1)", async () => {
    // `S11.8.6_A6_T4` CHECK#4. `new MyFunct` is an ordinary object, so
    // `__my__funct instanceof __my__funct` must throw — and the `catch` must see
    // a real TypeError, which requires the throw to originate IN wasm.
    const o = await run(
      `var MyFunct = function(){};\nvar __my__funct = new MyFunct;\n` +
        `try { __my__funct instanceof __my__funct; result = 0; }\n` +
        `catch (e) { result = (e instanceof TypeError) ? 1 : 0; }`,
    );
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("throws for an object-literal RHS", async () => {
    const o = await run(
      `try { ({}) instanceof ({}); result = 0; } catch (e) { result = (e instanceof TypeError) ? 1 : 0; }`,
    );
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("does NOT throw for a callable RHS reached through a `Function`-typed binding", async () => {
    // Guard against the §7.3.20-step-1 rule over-firing: lib.d.ts models
    // `interface Function` with NO call signature, so a naive
    // "no signatures ⇒ not callable" test would emit an unconditional TypeError
    // for a real function value — a WRONG answer, not a missed conversion.
    //
    // The observable used to be the PRESENCE of `env::__instanceof_check`,
    // i.e. exactly the leak #2916 Slice B retires. Same property, stated by the
    // ANSWER instead: the operator evaluates to `false` (the documented residual
    // for a closure RHS whose prototype object has no runtime edge) rather than
    // throwing, and the binary is host-free.
    const o = await run(
      `var f: Function = function(){};\nvar obj = {};\n` +
        `try { result = (obj instanceof (f as any)) ? 1 : 0; } catch (e) { result = 9; }`,
    );
    expect(o.result, "a Function-typed RHS must not be treated as non-callable").toBe(0);
    expect(o.imports).toEqual([]);
  });

  // `Function(…)` gives a callable, not the fresh object that `new Function(…)` looks like: no TypeError.
  const declinedRhsShapes: Array<[string, string]> = [
    ["assigned from `Function(…)` after a bare `var`", `var FACTORY;\nFACTORY = Function("name", "this.name=name;");`],
    ["initialized with `new Function(…)`", `var FACTORY = new Function("name", "this.name=name;");`],
    ["initialized with `Function(…)`", `var FACTORY = Function("name", "this.name=name;");`],
  ];
  for (const [name, decl] of declinedRhsShapes) {
    it(`does not throw for an RHS ${name}`, async () => {
      const o = await run(`${decl}\nresult = ({}) instanceof (FACTORY as any) ? 1 : 0;`);
      expect(o.result).toBe(0);
      expect(o.imports).toEqual([]);
    });
  }

  it("answers `x instanceof <alias of Object>` without the host predicate", async () => {
    // `S11.8.6_A2.1_T1` CHECK#3/#4 — the RHS identifier does not carry the
    // builtin's name, so the builtin dispatch used to be skipped entirely.
    const o = await run(`var OBJECT = Object;\nvar obj = {};\nresult = (obj instanceof OBJECT) ? 1 : 0;`);
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("keeps a user function constructor answering true through the alias rule", async () => {
    // The alias rewrite must never capture a USER constructor (its `typeof F`
    // type is not an `XConstructor` interface) — #3962's native answer stands.
    const o = await run(`function F(){ this.x = 1; }\nvar f = new F();\nresult = (f instanceof F) ? 1 : 0;`);
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });
});

/**
 * (#2916 Slice B) The fully-dynamic RHS substrate — `native-dynamic-instanceof.ts`.
 *
 * Every case here reaches `emitDynamicInstanceOf` (no static rule can resolve
 * the RHS), which used to be the sole remaining `env::__instanceof_check` site.
 * Each asserts BOTH halves: the answer AND a zero-import binary.
 *
 * The `as any` on the RHS is load-bearing — it is what defeats every
 * compile-time classification (the primitive-RHS throw, the builtin-alias
 * rewrite, #3962's user-fnctor arm) and forces the dynamic path.
 */
describe("#2916 Slice B — fully-dynamic instanceof RHS, host-free", () => {
  it.each(["null", "42"])("throws a TypeError for the run-time RHS %s (§13.10.2 step 1)", async (value) => {
    const o = await run(
      `var C: any = ${value};\nvar obj: any = {};\n` +
        `try { result = obj instanceof C ? 1 : 0; } catch (e) { result = e instanceof TypeError ? 9 : 8; }`,
    );
    expect(o.result).toBe(9);
    expect(o.imports).toEqual([]);
  });

  it("does NOT throw for a builtin constructor reached dynamically", async () => {
    // The measured wrong-throw that removed the arm above:
    // `built-ins/TypedArrayConstructors/ctors/object-arg/iterator-is-null-as-array-like.js`
    // answered "Right-hand side of 'instanceof' is not callable" where the host
    // predicate answers `false`. `Int8Array`'s bare value classifies as
    // `typeof "boolean"` standalone (a separate representation gap), so this
    // shape is the direct regression pin for it.
    const o = await run(
      `var C: any = Int8Array;\nvar a: any = new Int8Array(2);\n` +
        `try { result = (a instanceof C) ? 1 : 0; } catch (e) { result = 9; }`,
    );
    expect(o.result, "a dynamically-reached builtin constructor must not throw").not.toBe(9);
    expect(o.imports).toEqual([]);
  });

  it("answers a primitive LHS `false` before reading the RHS prototype (§7.3.20 step 3)", async () => {
    // Step 3 precedes step 4, so a primitive V short-circuits WITHOUT the
    // `prototype` read — the ordering #2702 documents. Both operands are `any`
    // so neither static fold applies.
    const o = await run(
      `var C: any = function(){};\nvar v: any = 7;\n` +
        `try { result = (v instanceof C) ? 1 : 0; } catch (e) { result = 9; }`,
    );
    expect(o.result).toBe(0);
    expect(o.imports).toEqual([]);
  });

  it("answers a dynamically-held fnctor RHS through its prototype edge, never a throw", async () => {
    // Formerly THE DOCUMENTED RESIDUAL (answered `false`): the closure's edge
    // to its per-fnctor prototype global existed, but the instance side had no
    // `[[Prototype]]` ladder unless some fnctor was gate-approved. (#6951) every
    // constructed ordinary fnctor now gets the ladder, so §7.3.20 answers `true`.
    const o = await run(
      `function F(){ this.x = 1; }\nvar C: any = F;\nvar f: any = new F();\n` +
        `try { result = (f instanceof C) ? 1 : 0; } catch (e) { result = 9; }`,
    );
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("does NOT throw for a non-callable GC struct of unknown callability", async () => {
    // Class VALUES are `typeof "object"` in this backend, so a blanket
    // "not callable ⇒ TypeError" would turn `x instanceof C` — a legitimate
    // true/false — into a spurious catchable TypeError. Host parity
    // (`runtime.ts:2400`). The provably-non-callable cases still throw, one
    // dispatch step earlier, via `tryEmitNonCallableRhsThrow` (asserted above).
    const o = await run(
      `class K { m(): number { return 1; } }\nvar C: any = K;\nvar obj: any = new K();\n` +
        `try { result = (obj instanceof C) ? 1 : 0; } catch (e) { result = 9; }`,
    );
    expect(o.result).not.toBe(9);
    expect(o.imports).toEqual([]);
  });

  it("evaluates BOTH operands, in source order, before answering (§13.10.1)", async () => {
    const o = await run(
      `var order = "";\nfunction lhs(): any { order = order + "L"; return {}; }\n` +
        `function rhs(): any { order = order + "R"; return null; }\n` +
        `try { lhs() instanceof rhs(); } catch (e) { result = order === "LR" && e instanceof TypeError ? 1 : 0; }`,
    );
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });
});

describe("#2916 — host-free Object.prototype.isPrototypeOf in standalone", () => {
  it("answers Object.prototype.isPrototypeOf(objectLiteral) without a host import", async () => {
    // `S8.6.2_A1` CHECK#1. The receiver types as the `Object` INTERFACE, which
    // routed to `compileExternMethodCall` → `env::Object_isPrototypeOf`.
    const o = await run(`var __obj = {};\nresult = Object.prototype.isPrototypeOf(__obj) ? 1 : 0;`);
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("answers Object.prototype.isPrototypeOf(<binding holding a `new`>) without a host import", async () => {
    // `S13.2.2_A3_T1` CHECK#2 — untyped JS infers `any` for `new __FACTORY()`,
    // so the #2994 flag test declines; the binding is provably an object.
    const o = await run(
      `function __FACTORY(){};\n__FACTORY.prototype = 1;\nvar __device = new __FACTORY();\n` +
        `result = Object.prototype.isPrototypeOf(__device) ? 1 : 0;`,
    );
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("declines the object-binding fold when the binding is reassigned", async () => {
    // A reassigned binding could hold a primitive at the call site, so folding
    // to `true` would be a WRONG answer. The runtime walk answers instead.
    const o = await run(`var v: any = new Object();\nv = 5;\nresult = Object.prototype.isPrototypeOf(v) ? 1 : 0;`);
    expect(o.result).toBe(0);
    expect(o.imports).toEqual([]);
  });

  it("answers <Builtin>.prototype.isPrototypeOf(<builtin instance>) without a host import", async () => {
    // `S15.7.2.1_A2` / `S15.10.4.1_A7_T2` — the argument is a BINDING, not the
    // `new` expression itself, so the fold has to go through its static type.
    const o = await run(`var x2 = new Number(2);\nresult = Number.prototype.isPrototypeOf(x2) ? 1 : 0;`);
    expect(o.result).toBe(1);
    expect(o.imports).toEqual([]);
  });

  it("answers a non-descendant receiver as false, host-free", async () => {
    const o = await run(
      `function FooObj(){};\nvar protoObj = {};\nvar obj = new FooObj;\n` +
        `result = protoObj.isPrototypeOf(obj) ? 1 : 0;`,
    );
    expect(o.result).toBe(0);
    expect(o.imports).toEqual([]);
  });
});
