// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

async function expectAccepted(src: string, target: "standalone" | "wasi" = "standalone") {
  const r = await compile(src, { target });
  expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
  const labels = r.imports.map((i) => `${i.module}::${i.name}`);
  expect(labels.some((l) => /JSON_stringify|JSON_parse/.test(l))).toBe(false);
  return r;
}

describe("#1599 --target standalone refuses dynamic unsupported JSON shapes", () => {
  it("compiles JSON.stringify of a dynamic object (#2166 PR-A — pure-Wasm __json_stringify_value)", async () => {
    // PR-A serialises a runtime `$Object` graph with the recursive native
    // codec instead of refusing (or silently folding the declaration literal).
    await expectAccepted(`export function f(o: { a: number }): string { return JSON.stringify(o); }`);
  });

  it("compiles JSON.stringify of a dynamic array (closed typed-vec — #1599 Phase 2 carriers)", async () => {
    // The codec normalises a `__vec_*` into its `$ObjVec` arm (#4085).
    await expectAccepted(`export function f(a: number[]): string { return JSON.stringify(a); }`);
  });

  it("compiles JSON.stringify of a tuple (#7862 — opened into the `$ObjVec` arm)", async () => {
    await expectAccepted(`export function f(a: [number, string]): string { return JSON.stringify(a); }`);
  });

  it("compiles JSON.stringify of a dynamic string (#1599 Phase 2 — pure-Wasm __json_quote_string)", async () => {
    await expectAccepted(`export function f(s: string): string { return JSON.stringify(s); }`);
  });

  it("compiles JSON.stringify of a dynamic number", async () => {
    await expectAccepted(`export function f(n: number): string { return JSON.stringify(n); }`);
  });

  it("compiles dynamic JSON.parse text (PR-C codec, no longer refused)", async () => {
    // #2166 PR-C: a runtime-string `JSON.parse` now routes to the pure-Wasm
    // recursive-descent `__json_parse_text` codec (host-import-free), so a
    // dynamic-text parse + property read compiles instead of refusing.
    await expectAccepted(`export function f(s: string): number { return JSON.parse(s).x; }`);
  });

  it("compiles JSON.parse of a static string literal property read", async () => {
    await expectAccepted(`export function f(): number { return JSON.parse('{"x":42}').x; }`);
  });
});

describe("#1599 primitive JSON.stringify slice still works standalone (#1324)", () => {
  async function runStandalone(src: string, expected: string | undefined) {
    const r = await compile(src, { target: "standalone" });
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    // No JSON host import was registered.
    const labels = r.imports.map((i) => `${i.module}::${i.name}`);
    expect(labels.some((l) => /JSON_stringify|JSON_parse/.test(l))).toBe(false);
  }

  it("JSON.stringify(null) compiles standalone", async () => {
    await runStandalone(`export function f(): string { return JSON.stringify(null); }`, "null");
  });

  it("JSON.stringify(true) compiles standalone", async () => {
    await runStandalone(`export function f(): string { return JSON.stringify(true); }`, "true");
  });

  it("JSON.stringify of a static object compiles standalone", async () => {
    await runStandalone(
      `export function f(): string { return JSON.stringify({ a: 1, b: [2, 3] }); }`,
      '{"a":1,"b":[2,3]}',
    );
  });
});

describe("#1599 default (JS-host) mode uses the same native codec", () => {
  // (#6979) The JS-host lane no longer imports `env::JSON_stringify` / `env::JSON_parse`: every target compiles JSON
  // through the native codec, so the default mode must compile these shapes without a JSON host import.
  it("compiles JSON.stringify of an object in default mode", async () => {
    const r = await compile(`export function f(): string { return JSON.stringify({ a: 1 }); }`, {});
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    const labels = r.imports.map((i) => `${i.module}::${i.name}`);
    expect(labels.some((l) => /JSON_stringify/.test(l))).toBe(false);
  });

  it("compiles JSON.parse in default mode", async () => {
    const r = await compile(`export function f(s: string): number { return JSON.parse(s).x; }`, {});
    expect(r.success, r.errors.map((e) => e.message).join("\n")).toBe(true);
    const labels = r.imports.map((i) => `${i.module}::${i.name}`);
    expect(labels.some((l) => /JSON_parse/.test(l))).toBe(false);
  });
});

describe("#1599 target standalone refuses dynamic unsupported JSON shapes", () => {
  itAnswersAsNode([
    [
      "compiles JSON.stringify of a dynamic array (closed typed-vec — #1599 Phase 2 carriers)",
      "export function f(a: number[]): string { return JSON.stringify(a); }",
      {},
    ],
    [
      "compiles JSON.stringify of a tuple (#7862 — opened into the `$ObjVec` arm)",
      "export function f(a: [number, string]): string { return JSON.stringify(a); }",
      {},
    ],
    [
      "still rejects JSON.stringify with a dynamic space argument",
      "export function f(o: { a: number }, n: number): string { return JSON.stringify(o, null, n); }",
      {},
    ],
    [
      "compiles dynamic JSON.parse text (PR-C codec, no longer refused)",
      "export function f(s: string): number { return JSON.parse(s).x; }",
      {},
    ],
  ]);
});
