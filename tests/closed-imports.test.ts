import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import type { ImportDescriptor } from "../src/index.js";
import { buildImports } from "../src/runtime.js";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("ImportDescriptor manifest", () => {
  it.each([
    ["a text", `export function f(): string { return "hello"; }`],
    ["console.log", `export function f(): void { console.log(42); }`],
    ["a method of a text", `export function f(s: string): string { return s.trim(); }`],
    ["a number as text", `export function f(x: number): string { return x.toString(); }`],
  ])("imports nothing for %s", async (_what, source) => {
    const result = await compile(source);
    expect(result.success).toBe(true);
    expect(result.imports).toEqual([]);
  });

  it("Math methods are inlined (no host imports for trig/transcendental)", async () => {
    const result = await compile(`
      export function f(x: number): number { return Math.exp(x); }
    `);
    expect(result.success).toBe(true);
    // Math.exp is now inlined as pure Wasm — no host import
    const mathImport = result.imports.find((i) => i.name === "Math_exp");
    expect(mathImport).toBeUndefined();
  });

  it("does not include wasm:js-string module imports in env manifest", async () => {
    const result = await compile(`
      export function f(): string { return "a" + "b"; }
    `);
    expect(result.success).toBe(true);
    const jsStringImports = result.imports.filter((i) => i.module === "wasm:js-string");
    expect(jsStringImports.length).toBe(0);
  });
});

describe("closed buildImports", () => {
  it("refuses an import that the runtime does not know", () => {
    const intent = { type: "string_method", method: "trim" } as unknown as ImportDescriptor["intent"];
    expect(() => buildImports([{ module: "env", name: "string_trim", kind: "func", intent }])).toThrow(
      "Unhandled ImportIntent type: string_method",
    );
  });

  it("builds env from manifest with Math", () => {
    const manifest: ImportDescriptor[] = [
      { module: "env", name: "Math_floor", kind: "func", intent: { type: "math", method: "floor" } },
    ];
    const imports = buildImports(manifest);
    expect(imports.env.Math_floor(3.7)).toBe(3);
  });

  it("builds env from manifest with extern class get", () => {
    const manifest: ImportDescriptor[] = [
      {
        module: "env",
        name: "Foo_get_bar",
        kind: "func",
        intent: { type: "extern_class", className: "Foo", action: "get", member: "bar" },
      },
    ];
    const imports = buildImports(manifest);
    expect(imports.env.Foo_get_bar({ bar: 42 })).toBe(42);
  });

  it("does not include unlisted imports", () => {
    const manifest: ImportDescriptor[] = [
      { module: "env", name: "Math_floor", kind: "func", intent: { type: "math", method: "floor" } },
    ];
    const imports = buildImports(manifest);
    expect(imports.env.Math_ceil).toBeUndefined();
    expect(imports.env.__extern_get).toBeUndefined();
    expect(imports.env.string_constructor).toBeUndefined();
  });

  it("extern class new uses deps", () => {
    class MyWidget {
      x: number;
      constructor(x: number) {
        this.x = x;
      }
    }
    const manifest: ImportDescriptor[] = [
      {
        module: "env",
        name: "Widget_new",
        kind: "func",
        intent: { type: "extern_class", className: "Widget", action: "new" },
      },
    ];
    const imports = buildImports(manifest, { Widget: MyWidget });
    const w = imports.env.Widget_new(7);
    expect(w).toBeInstanceOf(MyWidget);
    expect((w as any).x).toBe(7);
  });
});

describe("security: closed import surface", () => {
  it("unlisted import names are absent from env", () => {
    const manifest: ImportDescriptor[] = [
      { module: "env", name: "Math_floor", kind: "func", intent: { type: "math", method: "floor" } },
    ];
    const imports = buildImports(manifest);
    // Use hasOwnProperty to check only the closed env's own keys,
    // not inherited properties like __proto__ and constructor.
    const has = (key: string) => Object.prototype.hasOwnProperty.call(imports.env, key);
    expect(has("__proto__")).toBe(false);
    expect(has("constructor")).toBe(false);
    expect(has("Element_get___proto__")).toBe(false);
    expect(has("Element_get_constructor")).toBe(false);
    expect(has("__extern_get")).toBe(false);
    expect(has("string_constructor")).toBe(false);
    // The only own property should be Math_floor
    expect(has("Math_floor")).toBe(true);
  });

  it("extern class get only accesses the declared member", () => {
    const manifest: ImportDescriptor[] = [
      {
        module: "env",
        name: "Element_get_textContent",
        kind: "func",
        intent: { type: "extern_class", className: "Element", action: "get", member: "textContent" },
      },
    ];
    const imports = buildImports(manifest);
    const fake = { textContent: "hello", __proto__: "evil" };
    expect(imports.env.Element_get_textContent(fake)).toBe("hello");
  });

  it("full compile-to-instantiate round-trip with closed imports", async () => {
    const result = await compile(`
      export function f(x: number): number {
        return Math.exp(x);
      }
    `);
    expect(result.success).toBe(true);
    // Math.exp is now inlined as pure Wasm — may have zero host imports

    const imports = buildImports(result.imports);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, imports as WebAssembly.Imports);
    expect((instance.exports as any).f(0)).toBeCloseTo(1, 5);
  });

  it("compileAndInstantiate works end-to-end", async () => {
    const { compileAndInstantiate } = await import("../src/runtime.js");
    const exports = await compileAndInstantiate(`
      export function add(a: number, b: number): number { return a + b; }
    `);
    expect((exports as any).add(2, 3)).toBe(5);
  });

  it("compileAndInstantiate with string literals", async () => {
    const { compileAndInstantiate } = await import("../src/runtime.js");
    const exports = await compileAndInstantiate(`
      export function greet(): string { return "hello world"; }
    `);
    expect((exports as any).greet()).toBe("hello world");
  });
});

describe("ImportDescriptor manifest", () => {
  itAnswersAsNode([
    [
      "includes extern class imports",
      `declare class Element {
  textContent: string;
  appendChild(child: Element): void;
}
export function getText(el: Element): string {
  return el.textContent;
}`,
      {},
    ],
  ]);
});
