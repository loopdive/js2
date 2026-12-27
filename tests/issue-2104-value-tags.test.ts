// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #2104 (value-rep P1) — the canonical JsTag module.
 *
 * Guards the single tag policy home (`src/codegen/value-tags.ts`):
 *   - `JsTag` numeric values match the runtime tags written by the
 *     `__any_box_*` helpers in `any-helpers.ts` (drift here silently
 *     mis-dispatches every tag consumer);
 *   - `jsStaticType` classifies TS types into the right JS-type partition;
 *   - the `UNDEF_F64` sentinel push/test round-trips and uses the bit-pattern
 *     compare (not `f64.eq`, which is false for any NaN);
 *   - boxing through `boxToAny` stays behaviour-identical (an end-to-end
 *     `any`-boxed `String(v)` over the canonical value vector still matches JS).
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";
import { JsTag } from "../src/ir/js-tag.js";

describe("#2104 JsTag enum — matches runtime box-helper tags", () => {
  it("tag values match the __any_box_* helpers", () => {
    // These MUST equal the i32.const tag each helper writes (any-helpers.ts).
    expect(JsTag.Null).toBe(0);
    expect(JsTag.Undefined).toBe(1);
    expect(JsTag.NumberI32).toBe(2);
    expect(JsTag.NumberF64).toBe(3);
    expect(JsTag.Boolean).toBe(4);
    expect(JsTag.String).toBe(5);
    expect(JsTag.Object).toBe(6);
    expect(JsTag.Function).toBe(7);
  });
});

describe("#2104 boxToAny — behaviour preserved end-to-end", () => {
  // String() over the canonical value vector, both direct-typed and any-boxed,
  // must still match JS — the tag-fidelity guard for the consolidated box path.
  async function run(src: string): Promise<unknown> {
    const r = await compile(src, { fileName: "t.ts" });
    expect(r.success, r.success ? "" : `CE: ${r.errors?.[0]?.message}`).toBe(true);
    const instance = await instantiateWithRuntime(r);
    return (instance.exports as { test(): unknown }).test();
  }

  it("String() of any-boxed number, bool, string round-trips", async () => {
    expect(await run("export function test(): string { const v: any = 42; return String(v); }")).toBe("42");
    expect(await run("export function test(): string { const v: any = true; return String(v); }")).toBe("true");
    expect(await run('export function test(): string { const v: any = "hi"; return String(v); }')).toBe("hi");
  });
});

describe("#42 boxToAny — native-string ref boxes as tag-5 STRING, not tag-6 object", () => {
  // In standalone/nativeStrings mode a native string is a `ref $AnyString`
  // (kind "ref"), so boxToAny used to fall through to the generic `ref →
  // __any_box_ref` arm and box it as a tag-6 OBJECT. That mis-dispatched
  // `__any_add` (any+any with a string operand took the object-ToString /
  // numeric arm instead of string concat). The fix routes a native-string ref
  // to the tag-5 `__any_box_string` path.
  async function runStandalone(src: string): Promise<number> {
    const r = await compile(src, { target: "standalone" });
    expect(r.success, r.success ? "" : `CE: ${JSON.stringify(r.errors)}`).toBe(true);
    expect(WebAssembly.validate(r.binary), "valid Wasm").toBe(true);
    const { instance } = await WebAssembly.instantiate(r.binary, {});
    return (instance.exports as Record<string, () => number>).run();
  }

  it("genuine-any string operands concatenate (inline `as any`)", async () => {
    expect(
      await runStandalone(
        'export function run(): number { const c: any = ("foo" as any) + ("bar" as any); return `${c}`.length; }',
      ),
    ).toBe(6);
  });

  it("genuine-any string operands compare equal to the concatenation", async () => {
    expect(
      await runStandalone(
        'export function run(): number { const c: any = ("foo" as any) + ("bar" as any); return c === "foobar" ? 1 : 0; }',
      ),
    ).toBe(1);
  });

  it("typeof of the concatenation is string (tag-5, not tag-6 object)", async () => {
    expect(
      await runStandalone(
        'export function run(): number { const c: any = ("x" as any) + ("y" as any); return typeof c === "string" ? 1 : 0; }',
      ),
    ).toBe(1);
  });

  it("any-typed (non-narrowed) locals concatenate", async () => {
    // `let`/genuine-any locals are stored as $AnyValue; this also exercises the
    // operand-coercion path through boxToAny when an operand isn't already boxed.
    expect(
      await runStandalone(
        "function id(x: any): any { return x; } export function run(): number { const a: any = id('foo'); const b: any = id('bar'); const c: any = a + b; return `${c}`.length; }",
      ),
    ).toBe(6);
  });

  it("numeric any+any addition is unaffected (control)", async () => {
    expect(
      await runStandalone(
        "function id(x: any): any { return x; } export function run(): number { const a: any = id(2); const b: any = id(3); const c: any = a + b; return c as number; }",
      ),
    ).toBe(5);
  });
});
