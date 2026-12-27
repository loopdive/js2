import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("ES5 standalone getOwnPropertyDescriptor function properties", () => {
  it("keeps the eval provider demand-gated", async () => {
    const result = await compile(`export function plainGlobal(): boolean { return globalThis !== null; }`, {
      allowJs: true,
      fileName: "es5-standalone-gopd-demand.ts",
      skipSemanticDiagnostics: true,
      target: "standalone",
    });
    expect(result.success, result.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(result.binary));
    expect(imports.some((entry) => entry.module === "js2wasm:runtime-eval")).toBe(false);
  });

  it("keeps both descriptor values real and identity-stable", async () => {
    const result = await compile(
      `
const functionDesc: any = Object.getOwnPropertyDescriptor(Function.prototype, "constructor");
const evalDesc: any = Object.getOwnPropertyDescriptor(globalThis, "eval");
export function functionLive(): boolean {
  return functionDesc !== null && typeof functionDesc.value === "function" &&
    functionDesc.value === Function.prototype.constructor && functionDesc.value === Function &&
    functionDesc.writable === true && functionDesc.enumerable === false && functionDesc.configurable === true;
}
export function evalLive(): boolean {
  return evalDesc !== null && typeof evalDesc.value === "function" &&
    evalDesc.value === globalThis.eval && evalDesc.value === eval &&
    evalDesc.writable === true && evalDesc.enumerable === false && evalDesc.configurable === true;
}
`,
      {
        allowJs: true,
        fileName: "es5-standalone-getownpropertydescriptor.ts",
        skipSemanticDiagnostics: true,
        target: "standalone",
      },
    );
    expect(result.success, result.errors.map((e) => `L${e.line}: ${e.message}`).join("\n")).toBe(true);
    const instance = (await WebAssembly.instantiate(result.binary, {})).instance;
    const exports = instance.exports as { functionLive(): number; evalLive(): number };
    expect({ functionLive: exports.functionLive(), evalLive: exports.evalLive() }).toEqual({
      functionLive: 1,
      evalLive: 1,
    });
  });
});
