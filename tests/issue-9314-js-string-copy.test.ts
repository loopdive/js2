// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9314) `jsStringBuiltins`: the engine's `wasm:js-string` functions copy a string between JavaScript and the module. */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { MAILBOX } from "../src/shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../src/shared/contracts/value-bridge-abi.js";

const MAILBOX_EXPORT = VALUE_BRIDGE_PREFIX + MAILBOX;
const BUILTINS = { builtins: ["js-string"] };
// Not in TypeScript's library yet.
const { Module, Instance } = WebAssembly as unknown as {
  Module: { new (bytes: Uint8Array, options?: typeof BUILTINS): WebAssembly.Module } & Pick<
    typeof WebAssembly.Module,
    "imports" | "exports"
  >;
  Instance: typeof WebAssembly.Instance;
};

const PROGRAM = `
export function same(x) { return x; }
export function count(text) { return text.length; }
export function join(a, b) { return a + "-" + b; }
export function middle(text) { return text.slice(1, -1); }
export function big(text) { return BigInt(text) + 1n; }
export function fail(text) { throw new TypeError(text); }
`;

const build = async (source: string, options: CompileOptions) =>
  compile(source, { fileName: "program.js", ir: true, ...options });

describe("#9314 strings copied by the engine", async () => {
  const result = await build(PROGRAM, { jsStringBuiltins: true });
  const module = new Module(result.binary, BUILTINS);
  // An engine that provides the functions does not list them as imports.
  const provided = Module.imports(module).length === 0;

  it("imports the two copies and nothing else", () => {
    expect(result.errors).toEqual([]);
    expect(Module.imports(new Module(result.binary))).toEqual([
      { module: "wasm:js-string", name: "intoCharCodeArray", kind: "function" },
      { module: "wasm:js-string", name: "fromCharCodeArray", kind: "function" },
    ]);
  });

  it("imports nothing without the option, or where no string crosses", async () => {
    const plain = new Module((await build(PROGRAM, {})).binary);
    expect(Module.imports(plain)).toEqual([]);
    expect(Module.exports(plain).map(({ name }) => name)).not.toContain(MAILBOX_EXPORT);

    const numbers = "export function add(a: number, b: number): number { return a + b; }";
    const [off, on] = await Promise.all(
      [false, true].map((jsStringBuiltins) => build(numbers, { fileName: "add.ts", jsStringBuiltins })),
    );
    expect(on!.binary).toEqual(off!.binary);
  });

  it("is refused with linear memory", async () => {
    const { success, errors } = await build(PROGRAM, { target: "linear", jsStringBuiltins: true });
    expect(success).toBe(false);
    expect(errors[0]!.message).toContain("'jsStringBuiltins' with linear memory");
  });

  describe.runIf(provided)("in an engine that has them", () => {
    const { exports } = provided ? new Instance(module, {}) : { exports: {} };
    const api = wrapCompiledExports(result, exports) as Record<string, (...args: unknown[]) => unknown>;

    it.each([
      "",
      "a",
      "\u0000\uffff\ufeff",
      "\ud800bc\udc00",
      "\u{1f600}".repeat(5),
      "x\u4e00z\uabcd".repeat(1024),
      "0123456789".repeat(50_000),
    ])("carries every code unit (case %#)", (text) => {
      expect(api.same!(text)).toBe(text);
      expect(api.count!(text)).toBe(text.length);
      expect(api.join!(text, "b")).toBe(`${text}-b`);
      expect(api.middle!(text)).toBe(text.slice(1, -1));
    });

    it("carries the strings inside other values", () => {
      const value = { "a key": ["b", { c: "\ud800" }], "": "empty" };
      expect(api.same!(value)).toEqual(value);
      expect(api.big!("90071992547409930")).toBe(90071992547409931n);
      expect(() => api.fail!("no such text")).toThrow(new TypeError("no such text"));
    });

    it("keeps no string alive", () => {
      expect(api.same!("text")).toBe("text");
      expect((exports[MAILBOX_EXPORT] as WebAssembly.Global).value).toBeNull();
      expect(api.count!("text")).toBe(4);
      expect((exports[MAILBOX_EXPORT] as WebAssembly.Global).value).toBeNull();
    });

    it("works beside the page and the clock, in an optimized module", async () => {
      const page = await build(
        `export function show(text) { document.body.textContent = text; return document.body.textContent + Date.now(); }`,
        { jsStringBuiltins: true, optimize: 3 },
      );
      expect(page.errors).toEqual([]);
      expect(page.capabilityProviderDiagnostics ?? []).toEqual([]);
      const root = new JSDOM("<main></main>").window.document.querySelector("main")!;
      const imports = buildCompiledImports(page, { dateNow: () => 1234 }, { domRoot: root });
      const instance = new Instance(new Module(page.binary, BUILTINS), imports as unknown as WebAssembly.Imports);
      imports.setInstance!(instance);
      const { show } = wrapCompiledExports(page, instance.exports) as { show(text: string): string };
      const text = "\ud800x\u4e00".repeat(500);
      expect(show(text)).toBe(`${text}1234`);
      expect(root.textContent).toBe(text);
    }, 120_000);
  });
});
