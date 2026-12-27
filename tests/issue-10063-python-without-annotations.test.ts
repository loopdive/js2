// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10063) A Python file without annotations in a TypeScript program. The expected lines are those of CPython 3.14. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type CompileResult, compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const PROGRAM = readFileSync(new URL("fixtures/python/imported/without-annotations.py", import.meta.url), "utf8");
const PRINTED = readFileSync(new URL("fixtures/python/imported/without-annotations.txt", import.meta.url), "utf8");
const DEMO = readFileSync(
  new URL("../website/public/demos/python-import/program/readings.py", import.meta.url),
  "utf8",
);
/** Takes the annotations of the demo out; they are names and lists of names. */
const withoutAnnotations = (text: string): string =>
  text.replace(/ -> [\w[\]]+:/g, ":").replace(/(\w+): (?:int|float|list\[float\])(?=[,)]| =)/g, "$1");

describe.each(["standalone", "linear"] as const)("Python without annotations on %s", (target) => {
  const compile = (main: string, python: string): Promise<CompileResult> =>
    compileMulti({ "main.ts": main, "program.py": python }, "main.ts", { target, ir: true });

  async function run(main: string, python: string): Promise<string> {
    const { binary, errors } = await compile(main, python);
    expect(errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    return printedText(instance.exports);
  }

  it("prints what CPython prints", async () => {
    expect(await run(`import { main } from "./program.py";\nmain();`, PROGRAM)).toBe(PRINTED);
  });

  it("gives the demo the bytes that it has with annotations", async () => {
    const bare = withoutAnnotations(DEMO);
    expect(bare).not.toMatch(/float|: int/);
    const main = `import { smooth, summarize } from "./program.py";
console.log(summarize([1, 2, 4.5]).spread(), smooth([1, 2, 6], 2).join());`;
    const [typed, untyped] = await Promise.all([DEMO, bare].map((text) => compile(main, text)));
    expect(untyped!.errors).toEqual([]);
    expect(Buffer.from(untyped!.binary).equals(Buffer.from(typed!.binary))).toBe(true);
  });

  it("takes a number of TypeScript as a float, unless the code needs an int", async () => {
    const python = `def twice(x):
    return x * 2

def factorial(n):
    if n <= 1:
        return 1
    return n * factorial(n - 1)
`;
    const main = `import { factorial, twice } from "./program.py";
function attempt(call: () => unknown): void {
  try { console.log(call()); } catch (error) { console.log(String(error)); }
}
attempt(() => twice(1.5));
attempt(() => twice("a" as any));
attempt(() => factorial(5));
attempt(() => factorial(2.5));`;
    expect(await run(main, python)).toBe(`3
TypeError: twice(): 'x' has to be float
120
TypeError: factorial(): 'n' has to be int
`);
  });

  it.each([
    ["numbers or texts", "def add(a, b):\n    return a + b\n", "1: the parameter 'a' needs a type"],
    ["a text or a list", "def first(xs):\n    return xs[0]\n", "1: the parameter 'xs' needs a type"],
    [
      "two types for one parameter",
      "def f(x):\n    return str(x)\n\ndef g():\n    return f(3) + f(2.5)\n",
      "5: the argument 'x' of f() has to be of type int, not float",
    ],
    [
      "an int that becomes a float",
      "def mean(xs):\n    total = 0\n    for x in xs:\n        total += x\n    return total / len(xs)\n",
      "4: 'total' is of type int and cannot hold a value of type float",
    ],
  ])("refuses what the code leaves open: %s", async (_, python, message) => {
    const { errors } = await compile(`import "./program.py";`, python);
    expect(errors.map((error) => `${error.line}: ${error.message}`)).toEqual([message]);
  });
});
