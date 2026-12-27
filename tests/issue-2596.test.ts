import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";
import { instantiateWasm } from "../src/runtime.js";
import type { CompileOptions } from "../src/index.js";

// #2596: `.buffer` of a TypedArray and of a DataView.
async function runStandalone(source: string): Promise<Record<string, Function>> {
  const opts: CompileOptions = { target: "standalone" };
  const result = await compile(source, opts);
  if (!result.success) {
    throw new Error(`Compile failed:\n${result.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}`);
  }
  const built = buildImports(result.imports, undefined, result.stringPool);
  // instantiateWasm trapping `illegal cast` on first `.buffer` touch is exactly
  // the bug this fixes — a clean instantiate + correct byteLength is the assertion.
  const { instance } = await instantiateWasm(result.binary, built.env, built.string_constants);
  built.setExports?.(instance.exports as Record<string, Function>);
  return instance.exports as Record<string, Function>;
}

describe("#2596 — TypedArray .buffer.byteLength (no illegal cast, standalone)", () => {
  const cases: Array<[string, number, number]> = [
    ["Int32Array", 4, 16],
    ["Float64Array", 3, 24],
    ["Uint8Array", 10, 10],
    ["Int16Array", 5, 10],
    ["Int8Array", 7, 7],
    ["Int32Array", 0, 0], // empty — must not trap
  ];
  for (const [name, len, bytes] of cases) {
    it(`new ${name}(${len}).buffer.byteLength === ${bytes}`, async () => {
      const e = await runStandalone(`export function test(): number { return new ${name}(${len}).buffer.byteLength; }`);
      expect(e.test!()).toBe(bytes);
    });
  }

  it("`.buffer` stored to a local then read (byteLength === 16)", async () => {
    const e = await runStandalone(
      `export function test(): number {
         const a = new Int32Array(4);
         const buf = a.buffer;
         return buf.byteLength;
       }`,
    );
    expect(e.test!()).toBe(16);
  });
});

describe("#2596 — DataView .buffer.byteLength (bare + windowed, standalone)", () => {
  it("bare DataView(new ArrayBuffer(16)).buffer.byteLength === 16", async () => {
    const e = await runStandalone(
      `export function test(): number {
         const buf = new ArrayBuffer(16);
         return new DataView(buf).buffer.byteLength;
       }`,
    );
    expect(e.test!()).toBe(16);
  });

  it("the buffer of DataView(buf, 8, 16) is the whole buffer", async () => {
    const e = await runStandalone(
      `export function test(): number {
         const buf = new ArrayBuffer(32);
         const dv = new DataView(buf, 8, 16);
         return dv.buffer.byteLength;
       }`,
    );
    expect(e.test!()).toBe(32);
  });
});
