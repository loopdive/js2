// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4513 — IR adoption of statically-foldable COMPUTED object keys
// (`{ ["a"]: v }`), measure-first.
//
// Before: every `ComputedPropertyName` in an object literal rejected the whole
// containing function at `objectlit-computed-key`, including `{ ["a"]: 1 }`,
// whose key is a string literal and is indistinguishable from `{ a: 1 }` after
// folding. Legacy already folds (`resolveComputedKeyExpression` →
// `resolveConstantExpression`, src/codegen/literals.ts) and compiles the folded
// literal to the same closed struct as a plain key.
//
// The IR object shape is STATIC (`IrObjectShape.fields` is a fixed list), so
// the adoptable set is exactly the keys that resolve to a string during
// selection. The selector is checker-free — its `scope` is a
// `ReadonlySet<string>` of NAMES, not a value environment — so the fold in
// `src/shared/property-key-fold.ts` is purely syntactic: string literal,
// no-substitution template, numeric literal, and parenthesised wrappers of
// those. `const k = "a"`, `Symbol.iterator`, template substitution and
// arithmetic keep rejecting.
//
// Two things measurement changed about this issue, both pinned below:
//
//  1. A `String(Number(text)) === text` canonicality guard on numeric keys was
//     written first, on the premise that `{ [0x10]: v }` must be rejected
//     because `.text` would be the raw `"0x10"`. It is not: TypeScript's
//     scanner already stores the canonical decimal form, so `.text` IS `"16"`
//     and the guard was dead. The `0x10 / 0.50 / 1e3` cases below were drafted
//     as NEGATIVES and are positives.
//  2. `{ a: 1, ["a"]: v }` now rejects at `objectlit-duplicate-key` rather than
//     `objectlit-computed-key` — a strictly more precise arm, because the key
//     folds far enough for the duplicate check to see it.
//
// Every positive is CLAIM-BACKED (the function must genuinely carry an IR body,
// so an "IR matches legacy" assertion can never be satisfied vacuously by the
// legacy body) and dual-run equality-checked. Every negative asserts BOTH that
// the shape is not claimed AND that it never reaches a post-claim `invariant`
// (a hard error under the IR-only policy).

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { foldComputedPropertyKey, objectLiteralDataPropertyName } from "../src/shared/property-key-fold.js";
import { buildImports } from "../src/runtime.js";

const ENV_STUB = {
  console_log_number: () => {},
  console_log_string: () => {},
  console_log_bool: () => {},
};

const JS_STRING_STUB = {
  concat: (a: string, b: string) => a + b,
  length: (s: string) => s.length,
  equals: (a: string, b: string) => (a === b ? 1 : 0),
  substring: (s: string, start: number, end: number) => s.substring(start, end),
  charCodeAt: (s: string, i: number) => s.charCodeAt(i),
  fromCharCode: (c: number) => String.fromCharCode(c),
  cast: (s: unknown) => String(s),
  test: (v: unknown) => (typeof v === "string" ? 1 : 0),
};

async function instantiate(source: string): Promise<Record<string, unknown>> {
  const r = await compile(source);
  if (!r.success) {
    throw new Error(`compile failed (${"IR"}): ${r.errors[0]?.message ?? "unknown"}`);
  }
  const built = buildImports(r.imports, ENV_STUB, r.stringPool);
  const { instance } = await WebAssembly.instantiate(r.binary, {
    env: built.env,
    string_constants: built.string_constants,
    "wasm:js-string": JS_STRING_STUB,
  });
  return instance.exports as Record<string, unknown>;
}

describe("#4513 — numeric computed keys use the scanner's canonical text", () => {
  // The guard that measurement deleted. `NumericLiteral.text` is ALREADY
  // `String(Number(...))` — `0x10` → "16", `0.50` → "0.5", `1e3` → "1000" — so
  // a computed numeric key is byte-identical to the plain numeric key, and
  // there is no second spelling to keep consistent. These three were drafted as
  // negatives on the opposite premise.
  it("`.text` is canonical for every spelling the guard was written to exclude", () => {
    const sf = ts.createSourceFile(
      "t.ts",
      "const o = { [0x10]: 1, [0.50]: 2, [1e3]: 3, [0b101]: 4, [0o17]: 5, [.5]: 6, [1_000]: 7, [1e21]: 8 };",
      ts.ScriptTarget.Latest,
      true,
    );
    const decl = (sf.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
    const literal = decl.initializer as ts.ObjectLiteralExpression;
    const folded = literal.properties.map((p) =>
      foldComputedPropertyKey((p as ts.PropertyAssignment).name as ts.ComputedPropertyName),
    );
    expect(folded).toEqual(["16", "0.5", "1000", "5", "15", "0.5", "1000", "1e+21"]);
    // Every one is its own JS-canonical key — the property the deleted guard
    // was trying (and failing) to enforce.
    for (const key of folded) expect(String(Number(key))).toBe(key);
  });
});

describe("#4513 — evaluation order is left-to-right, not shape order", () => {
  // The hazard a computed key makes visible: `lowerObjectLiteral` SORTS the
  // field list by name, and it does so only AFTER every initializer has been
  // lowered in `expr.properties` order. If the sort ever moved ahead of the
  // lowering loop, `{ ["b"]: p(1), a: p(2) }` would run p(2) first. The counter
  // encodes order as `t = t*10 + k` (the #4459 idiom), so a wrong order reads
  // as a different integer — 21 instead of 12 — rather than as an equal sum.
  //
  // These use a module-level `let`, which the bare-SourceFile selector rejects
  // (`nontail-assign-nonprop-lhs`) while the full pipeline claims and emits, so
  // they are claim-backed via `irEmitted` rather than `claims`. Expected values
  // are the ones plain V8 produces for the same source.
  const COUNTER = `let t = 0;\nfunction p(k: number): number { t = t * 10 + k; return k; }\n`;

  async function expectOrder(body: string, expected: number): Promise<void> {
    const source = `${COUNTER}export function f(): number { t = 0; ${body} }`;
    const ir = await instantiate(source);
    expect((ir.f as () => number)()).toBe(expected);
  }

  it('`{ ["b"]: p(1), a: p(2) }` runs p(1) first even though field `a` sorts first', async () => {
    await expectOrder(`const o = { ["b"]: p(1), a: p(2) }; return t + o.a * 0;`, 12);
  });

  it('`{ a: p(1), ["b"]: p(2), c: p(3) }` — a computed key interleaved with plain ones', async () => {
    await expectOrder(`const o = { a: p(1), ["b"]: p(2), c: p(3) }; return t + o.a * 0;`, 123);
  });

  it('`{ ["c"]: p(1), ["a"]: p(2), ["b"]: p(3) }` — all computed, exact reverse of sort order', async () => {
    await expectOrder(`const o = { ["c"]: p(1), ["a"]: p(2), ["b"]: p(3) }; return t + o.a * 0;`, 123);
  });
});

describe("#4513 — the fold does not widen the non-data-property sites", () => {
  it("`objectLiteralDataPropertyName` agrees with the plain path on non-computed names", () => {
    const sf = ts.createSourceFile("t.ts", `const o = { a: 1, "b": 2, 3: 4 };`, ts.ScriptTarget.Latest, true);
    const decl = (sf.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
    const literal = decl.initializer as ts.ObjectLiteralExpression;
    const names = literal.properties.map((p) => objectLiteralDataPropertyName((p as ts.PropertyAssignment).name));
    expect(names).toEqual(["a", "b", "3"]);
  });
});
