// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9770) A key of a binding pattern names a property, also where the page or the host has a global of that name.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const NAMES = ["top", "name", "length", "parent", "status", "event", "self", "fetch"];

/** `take()` adds what three patterns per name take from an object by it. */
const PROGRAM = `${NAMES.map(
  (name) => `
  const ${name}Of = ({ ${name}: p }) => p;
  const ${name}Or = ({ ${name}: p = 20 }) => p;
  const ${name}In = ({ ${name}: { at: p } }) => p;`,
).join("")}
  export function take() {
    return ${NAMES.map((name) => `${name}Of({ ${name}: 1 }) + ${name}Or({}) + ${name}In({ ${name}: { at: 300 } })`).join(" + ")};
  }`;

// The path that a user gets, which stops at a global it does not serve.
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());

describe("#9770 names of globals as keys of binding patterns", () => {
  it.each(["m.js", "m.ts"])("are properties in %s", async (fileName) => {
    const result = await compile(PROGRAM, { fileName, allowJs: true, skipSemanticDiagnostics: true });
    expect(result.errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect(wrapCompiledExports(result, instance).take()).toBe(NAMES.length * 321);
  });

  it("a pattern's default still reads the global", async () => {
    const result = await compile("export const f = ({ top: p = top }) => p;", { fileName: "m.js", allowJs: true });
    expect(result.errors.map(({ message }) => message)).toEqual([expect.stringContaining("does not support 'top'")]);
  });
});
