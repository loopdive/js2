// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7106) A regular expression that nothing uses does no harm, in a function or between statements.
import { describe, expect, it } from "vitest";
import { compile, wrapCompiledExports } from "../src/index.js";

async function build(source: string) {
  return compile(source, {
    fileName: "test.js",
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
    target: "standalone",
  } as Parameters<typeof compile>[1]);
}

async function run(result: Awaited<ReturnType<typeof build>>): Promise<number> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
  (result.importObject as { setInstance?: (i: WebAssembly.Instance) => void } | undefined)?.setInstance?.(instance);
  (instance.exports.__module_init as (() => void) | undefined)?.();
  return wrapCompiledExports(result, instance).run!() as number;
}

describe("#7106: a regular expression that nothing uses", () => {
  const inFunction = `function f() { /1/g; return 1; }
export function run() { return f(); }`;
  const atTopLevel = `var x = { length: 3000 };
{ x.length }
/1/g;
export function run() { return x.length === 3000 ? 1 : 0; }`;

  it.each([
    ["in a function", inFunction],
    ["between statements", atTopLevel],
  ])(
    "%s",
    async (_name, source) => {
      expect(await run(await build(source))).toBe(1);
    },
    120_000,
  );
});
