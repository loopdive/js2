// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7136) What `console` prints for values of every type, on the standalone target and through WASI, compared with Node.
import { readFileSync } from "node:fs";
import { format } from "node:util";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { ts } from "../src/ts-api.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

type Target = "standalone" | "wasi";
type Printed = { stdout: string; stderr: string };

const METHODS = ["log", "warn", "error", "info", "debug"] as const;

/** What the exported `main` of `source` prints. A standalone program has one output for both. */
async function js2Prints(source: string, target: Target): Promise<Printed> {
  if (target === "wasi") {
    // The start of a command calls an exported `main`.
    const { out, err } = await runWasiCommand(source);
    return { stdout: out!, stderr: err! };
  }
  const result = await compile(source, { target, fileName: "console.ts", skipSemanticDiagnostics: true });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const { exports } = new WebAssembly.Instance(module);
  (exports.__module_init as (() => void) | undefined)?.();
  (exports.main as () => void)();
  const length = (exports.__stdout_prepare as () => number)();
  const unit = exports.__stdout_char as (i: number) => number;
  return { stdout: Array.from({ length }, (_, i) => String.fromCharCode(unit(i))).join(""), stderr: "" };
}

/** What Node prints for the same program. */
function nodePrints(source: string, target: Target): Printed {
  const printed = { stdout: "", stderr: "" };
  const console = Object.fromEntries(
    METHODS.map((method) => {
      const stream = target === "wasi" && (method === "warn" || method === "error") ? "stderr" : "stdout";
      return [method, (...values: unknown[]) => void (printed[stream] += format(...values) + "\n")];
    }),
  );
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports: { main?: () => void } = {};
  runInNewContext(outputText, { exports, console }, { timeout: 1000 });
  exports.main!();
  return printed;
}

const PROGRAMS = {
  "values of every type in a parameter": `function print(value: any): void { console.log(value); }
    function rope(): any { let s = "hello"; return s + "世界"; }
    export function main(): void {
      for (const value of ["ready", 42, -7.5, NaN, -0, "", "λ😀", rope(), true, null, undefined, {}, Symbol("token")] as any[])
        print(value);
    }`,
  "numbers and booleans that are known": `type u32 = number;
    class Unsigned { value: u32 = 4294967295; }
    export function main(): void {
      const seven = -7, one = -1;
      console.log(42); console.log(true); console.log(seven | 0); console.log(one >>> 0);
      console.log(new Unsigned().value);
    }`,
  "no argument, two arguments, an optional call and an argument that counts": `let count = 0;
    function take(value: any): any { count = count + 1; return value; }
    export function main(): void {
      console.log(); console.log(take("a"), "tail"); console.log?.(take("b")); console.log(count);
    }`,
  "every method": `export function main(): void { ${METHODS.map((m) => `console.${m}("${m}");`).join(" ")} }`,
};

describe.each(["standalone", "wasi"] as const)("#7136 console (%s)", (target) => {
  it.each(Object.entries(PROGRAMS))(
    "%s",
    async (_name, source) => {
      expect(await js2Prints(source, target)).toEqual(nodePrints(source, target));
    },
    240_000,
  );

  // A field of the type `i32` keeps 32 bits (#8930); for Node, it is a number like any other.
  it("prints what a field of 32 bits holds", async () => {
    const source = `type i32 = number; class C { value: i32 = 2147483647; }
      export function main(): void { const c = new C(); c.value = c.value + 1; console.log(c.value); }`;
    expect(await js2Prints(source, target)).toEqual({ stdout: "-2147483648\n", stderr: "" });
  });
});

describe("#7136 programs of the playground", () => {
  it.each([
    ["classes", "Rex makes a sound — woof!"],
    ["algorithms", "after  = [0,1,2,3,4,5,6,7,8,9]"],
  ])(
    "%s.ts prints what it prints in Node",
    async (file, witness) => {
      const source = readFileSync(new URL(`../website/playground/examples/js/${file}.ts`, import.meta.url), "utf8");
      const printed = await js2Prints(source, "wasi");
      expect(printed.stdout).toContain(witness);
      expect(printed).toEqual(nodePrints(source, "wasi"));
    },
    240_000,
  );
});
