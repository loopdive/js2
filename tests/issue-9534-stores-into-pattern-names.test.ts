// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9534) A name that a pattern declares holds what is stored into it later, of any type.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const FUNCTIONS: Readonly<Record<string, string>> = {
  swap: `let [a, b] = [1, 2]; [a, b] = [b, a]; return [a, b].join();`,
  swapInLoop: `let [a, b] = [1, 2]; for (let i = 0; i < 5; i++) [a, b] = [b, a + b]; return [a, b].join();`,
  text: `let [s, t] = ["a", "b"]; s = s + t; t = 3; return s + "," + typeof t;`,
  otherType: `let { x, y } = { x: 1, y: true }; x = "one"; y = null; return x + "," + y;`,
  undefinedFirst: `let [a, b] = [1]; const before = b; b = a; return before + "," + b;`,
  defaulted: `let { a = 1, b = "b" } = {}; [a, b] = [b, a]; return a + "," + b;`,
  nested: `let { p: [a], q: { b } } = { p: [1], q: { b: 2 } }; [a, b] = [b, a]; return a + "," + b;`,
  hoisted: `const early = typeof a; var [a, b] = [1, 2]; [a, b] = [b, a]; return early + a + b;`,
  entryLexical: `const read = () => a; let [a, b] = [1, 2]; [a, b] = [b, a]; return read() + "," + b;`,
  shared: `let [n, last] = [0, 0]; const add = (v) => { last = n; n = v; }; add("x"); add(2); return n + "," + last;`,
  numbers: `let [x, y] = [1, 2]; for (let i = 0; i < 3; i++) { x += y * 0.5; y -= 0.25; } return x + "," + y;`,
  length: `let { length } = [1, 2, 3]; length = length + 1; return length + "";`,
  lengthThenText: `let { length } = [1, 2, 3]; length = "s"; return length;`,
  copied: `let [a] = [1]; let c = a; a = "s"; c = a; return typeof c + c;`,
  fixed: `const [a, f] = [1, (v) => v + 1]; return f(a) + "";`,
  opaque: `const source = JSON.parse("[1,2]"); let [a, b] = source; [a, b] = [b, a]; return a + "," + b;`,
  parameter: `const f = ([a, b]) => { [a, b] = [b, a]; return a + "," + b; }; return f([1, 2]);`,
};

const program = Object.entries(FUNCTIONS)
  .map(([name, body]) => `function ${name}() { ${body} }\nconsole.log("${name} " + ${name}());`)
  .join("\n");

const answers = Object.entries(FUNCTIONS).map(([name, body]) => `${name} ${new Function(body)()}`);

const compiled = (source: string) =>
  compile(source, {
    ir: true,
    fileName: "input.js",
    allowJs: true,
    target: "standalone",
    skipSemanticDiagnostics: true,
  });

describe("#9534 stores into the names of a pattern", () => {
  it("give what they give in Node", async () => {
    const { binary, errors } = await compiled(program);
    expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
    expect(printedBy(binary).trim().split("\n")).toEqual(answers);
  }, 120_000);

  it("leave a name that only holds numbers a number", async () => {
    const loop = (declared: string) =>
      `export function run(m) { ${declared}; for (let i = 0; i < m; i++) { x += y * 0.5; y -= 0.25; } return x + y; }`;
    const [names, pattern] = await Promise.all(
      ["let x = 1, y = 2", "let [x, y] = [1, 2]"].map(
        async (declared) => (await compiled(loop(declared))).binary.length,
      ),
    );
    expect(pattern).toBe(names);
  }, 120_000);
});
