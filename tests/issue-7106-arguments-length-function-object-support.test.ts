// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

const OPTIONS = { target: "standalone", skipSemanticDiagnostics: true, deferTopLevelInit: true } as const;

const CASES = [
  {
    name: "prepares the reported arguments.length target with a member RHS",
    source: `
function subject(): number { return arguments.length; }
subject.equal = function (a, b) { return a === b; };
export function run(): number { return subject.equal(1, 1) ? 1 : 0; }
`,
  },
  {
    name: "executes the pure target's argc wrapper as well as its member call",
    source: `
function subject(): number { return arguments.length; }
subject.equal = function (a, b) { return a === b; };
export function run(): number { return subject.equal(subject(), 0) ? 1 : 0; }
`,
  },
] as const;

describe("#7106 function-object target arguments.length support", () => {
  it.each(CASES)("$name", async ({ source }) => {
    const result = await compile(source, OPTIONS);
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.errors).toEqual([]);
    const module = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const instance = new WebAssembly.Instance(module, {});
    const init = instance.exports.__module_init;
    expect(typeof init).toBe("function");
    (init as () => void)();
    expect(typeof instance.exports.run).toBe("function");
    expect((instance.exports.run as () => number)()).toBe(1);
  });
});

it.each(["standalone", "wasi"] as const)(
  "arguments.length counts the arguments of each call, with target %s",
  async (target) => {
    const result = await compile(
      `
function count(a: number, b: number): number { return arguments.length; }
export function under(): number { return count(1); }
export function exact(): number { return count(1, 2); }
export function over(): number { return count(1, 2, 3, 4); }
`,
      { target, skipSemanticDiagnostics: true, fileName: `issue-7106-plain-argc-${target}.ts` },
    );
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.errors).toEqual([]);
    const module = new WebAssembly.Module(result.binary);
    if (target === "standalone") expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { instance } = await instantiateOnWasi(result.binary);
    const exports = instance.exports as {
      under: () => number;
      exact: () => number;
      over: () => number;
    };
    // Revisit each arity after another call, so stale argc/extras cannot pass.
    expect(exports.over()).toBe(4);
    expect(exports.under()).toBe(1);
    expect(exports.exact()).toBe(2);
    expect(exports.under()).toBe(1);
    expect(exports.over()).toBe(4);
    expect(exports.exact()).toBe(2);
  },
);
