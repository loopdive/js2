// #1472: a module without a host has no `Buffer`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, compileProject } from "../src/index.js";

async function compileProjectFiles(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "issue-1472-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  const result = await compileProject(join(dir, "main.js"), {
    allowJs: true,
    skipSemanticDiagnostics: true,
    target: "standalone",
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  return WebAssembly.compile(result.binary);
}

async function run(module: WebAssembly.Module) {
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const instance = await WebAssembly.instantiate(module, {});
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return instance.exports as Record<string, (...args: unknown[]) => unknown>;
}

describe("#1472 — `Buffer.m(...)` receiver under --target standalone", () => {
  it("combined-stream's isStreamLike: a program that needs Node's Buffer is refused by name", async () => {
    const { success, errors } = await compile(
      `export function isStreamLike(stream) {
  return typeof stream !== "function" && typeof stream !== "string" && !Buffer.isBuffer(stream);
}`,
      { fileName: "combined.js" },
    );
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message).join("\n")).toContain("js2 does not support 'Buffer' yet");
  });

  it("control: a user-declared `Buffer` keeps its own binding", async () => {
    const module = await compileProjectFiles({
      "main.js": `
var Buffer = { isBuffer: function (x) { return x === 5; } };
export function test() { return (Buffer.isBuffer(5) ? 1 : 0) + (Buffer.isBuffer(4) ? 10 : 0); }
`,
    });
    expect((await run(module)).test()).toBe(1);
  });
});
