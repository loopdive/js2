// #8910 — the getting-started guide described a compiler mode that no longer
// existed. These tests compile and run the guide's own code blocks, so the next
// change that breaks a step fails here.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WASI } from "node:wasi";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

const guide = read("docs/getting-started.md");
const codeBlocks = [...guide.matchAll(/^```(\w+)\n(.*?)\n```$/gms)].map(([, language, code]) => ({ language, code }));
const [addSource, helloSource] = codeBlocks.filter(({ language }) => language === "ts").map(({ code }) => code);

async function compileGuideSource(source: string, fileName: string, target: "standalone" | "wasi") {
  const result = await compile(source, { fileName, target });
  expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
  return WebAssembly.compile(result.binary);
}

describe("#8910 getting-started guide", () => {
  it("runs the first module without imports", async () => {
    const module = await compileGuideSource(addSource!, "add.ts", "standalone");
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { exports } = await WebAssembly.instantiate(module, {});
    expect((exports.add as (a: number, b: number) => number)(2, 3)).toBe(5);
  });

  it("compiles the complete program to a WASI command", async () => {
    const module = await compileGuideSource(helloSource!, "hello.ts", "wasi");
    const wasi = new WASI({ version: "preview1" });
    const imported = new Set(WebAssembly.Module.imports(module).map(({ module: namespace }) => namespace));
    expect([...imported]).toEqual(Object.keys(wasi.getImportObject()));
    expect(WebAssembly.Module.exports(module).map(({ name }) => name)).toContain("_start");
  });

  it("names only flags that the command line accepts", () => {
    const cli = read("src/cli.ts");
    const flags = new Set(guide.match(/(?<=[`\s])--[a-z][a-z-]+/g));
    expect(flags.size).toBeGreaterThan(0);
    for (const flag of flags) expect(cli, flag).toContain(`"${flag}"`);
  });

  it("shows the same code on the website", () => {
    const page = new JSDOM(read("website/getting-started/index.html")).window.document;
    const shown = [...page.querySelectorAll("pre code")].map((code) => code.textContent);
    expect(shown).toEqual(codeBlocks.map(({ code }) => code));
  });
});
