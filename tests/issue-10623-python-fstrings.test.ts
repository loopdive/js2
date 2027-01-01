// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python f-string fields on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("allows the enclosing quote in the field and inside nested f-strings", async () => {
    await check(
      `notes = {"__notes__": "ok"}
print(f'got {notes['__notes__']!r}')
print(f"{f"{notes["__notes__"]}:{3}"}!")
print(f"{'''a"b'c'''!r}")
`,
      "got 'ok'\nok:3!\n'a\"b\\'c'\n",
    );
  });
  it("skips comments and nested literals while scanning field boundaries", async () => {
    await check(
      `print(f"{1  # neither } nor " ends this field
 + 2}")
print(f"{'\\n'.join(['a', 'b'])!r}")
print(f"{1, 2}")
print(f"{3 != 4}")
print(f"{{{23:{3}}}}")
print(f"{'x':#>3}")
`,
      "3\n'a\\nb'\n(1, 2)\nTrue\n{ 23}\n##x\n",
    );
  });
  it("uses __format__ in evaluation order even without a format spec", async () => {
    await check(
      `class C:
    def __init__(self): self.i = 0
    def __format__(self, spec):
        self.i += 1
        return str(self.i) + spec
    def __str__(self): return "s"
x = C()
print(f"{x} {x:!} {x:} {x!s}")
class Bad:
    def __format__(self, spec): return 1
try:
    print(f"{Bad()}")
except TypeError:
    print("bad")
`,
      "1 2! 3 s\nbad\n",
    );
  });
  it("preserves literal braces, raw backslashes and debug source", async () => {
    await check(
      `data = {"n": 7}
print(fr"{{\\path}} {data["n"]}")
print(f"{'\\t'=}")
print(f"{'\\\\'!r}")
`,
      "{\\path} 7\n'\\t'='\\t'\n'\\\\'\n",
    );
  });
  it("normalizes names after recognizing keywords and preserves debug spelling", async () => {
    await check(
      `π = 3
K = 2
café = 7
print(f"{π!s  } {K=} {K} {café!s  :>2}")
`,
      "3 K=2 2  7\n",
    );
  });
  it("omits comments from debug output but keeps quoted hashes", async () => {
    await check(
      `print(f"{1+2 = # comment
  }")
print(f"{'#'=}")
`,
      "1+2 = \n  3\n'#'='#'\n",
    );
  });
});
