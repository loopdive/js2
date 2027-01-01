// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { parsePython } from "../packages/frontend-python/src/parser.js";

const fixture = (ext: string) =>
  readFileSync(new URL(`fixtures/python/convert-colors.${ext}`, import.meta.url), "utf8");

it.each(["wasmgc", "linear", "evaluated"] as const)(
  "runs all six CPython colorsys conversions on %s",
  async (backend) => {
    const text = fixture("py");
    const bytes =
      backend === "evaluated"
        ? compileEvaluatedPython({ name: "main.py", text }, () => undefined)
        : compilePython(text, { backend });
    const { output, error, exports } = await runPython(bytes);
    expect(error).toBeUndefined();
    expect(output).toBe(fixture("txt"));
    if (backend !== "evaluated") {
      expect(exports.red!(0, 0.5, 1)).toBe(1);
      expect(exports.red!(0.5, 0.5, 1)).toBe(0);
      expect(exports.red!(1, 0.25, 0)).toBe(0.25);
    }
  },
);

it("loads each module once in order and binds each alias, also inside suites", async () => {
  const text = `import a as first, b.c, a as last
if True: import b.c as sub, a; print(sub.x, a.x)
class C:
    import a, b.c as sub
    y = a.x + sub.x
print(first.x, b.c.x, last.x, C.y)`;
  const files = new Map([
    ["a", 'print("a")\nx = 3'],
    ["b", 'print("b")'],
    ["b.c", 'print("c")\nx = 4'],
  ]);
  const { output, error } = await runPython(
    compileEvaluatedPython({ name: "main.py", text }, (name) => {
      const source = files.get(name);
      return source === undefined ? undefined : { name, text: source };
    }),
  );
  expect(error).toBeUndefined();
  expect(output).toBe("a\nb\nc\n4 3\n3 4 3 7\n");
});

it("locates a refused module at its own clause", () => {
  expect(() => compilePython("import math, missing", { backend: "wasmgc" })).toThrow(
    "line 1, column 14: the module 'missing' is not supported",
  );
});

it.each(["import math,", "import math, .sub", "import a as x,, b", "import .mod"])("rejects %s", (source) => {
  expect(() => parsePython(source)).toThrow("expected a name");
});

it("keeps relative imports exclusive to from clauses", () => {
  expect(parsePython("from .. import name\nfrom .sub import x as y")).toMatchObject([
    { kind: "from", module: ".." },
    { kind: "from", module: ".sub" },
  ]);
});
