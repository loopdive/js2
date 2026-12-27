import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";

describe("WASI target", () => {
  it("compiles process.exit(code) to WASI proc_exit", async () => {
    const source = `
      declare const process: { exit(code: number): void };
      process.exit(42);
    `;
    const result = await compile(source, { target: "wasi" });
    expect(result.success).toBe(true);

    expect(result.wat).toContain("wasi_snapshot_preview1");
    expect(result.wat).toContain("proc_exit");
  });

  it("does not add WASI imports in default gc mode", async () => {
    const result = await compile(`console.log("hello");`);
    expect(result.success).toBe(true);

    // Default mode should NOT have WASI imports
    expect(result.wat).not.toContain("wasi_snapshot_preview1");
    expect(result.wat).not.toContain("fd_write");
  });

  it("produces valid wasm binary for WASI target", async () => {
    const result = await compile(
      `
      export function add(a: number, b: number): number {
        return a + b;
      }
      console.log("hello");
    `,
      { target: "wasi" },
    );
    expect(result.success).toBe(true);

    // Validate the binary can be compiled by the Wasm engine
    // Note: we can't run it (no WASI runtime in test env) but can validate the module
    const module = await WebAssembly.compile(result.binary);
    expect(module).toBeInstanceOf(WebAssembly.Module);
  });
});
