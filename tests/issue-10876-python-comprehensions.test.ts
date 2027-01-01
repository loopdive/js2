// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Outputs measured against the bundled CPython 3.14.6 WASI guest. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python comprehension targets on %s", (backend) => {
  function compile(text: string) {
    return compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  }
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }
  it("rejects assignment and augmented assignment to all four comprehension forms", async () => {
    await check(
      String.raw`for kind in ["{x: y for y, x in ((1, 2), (3, 4))}", "[x for x in range(1)]", "{x for x in range(1)}", "(x for x in range(1))"]:
    for op in [" = 5"," += 5"]:
        try: compile(kind+op,"<test>","exec")
        except SyntaxError as exc: print(exc.msg, exc.lineno, exc.offset, exc.end_offset)
        else: print("ok")
`,
      "cannot assign to dict comprehension here. Maybe you meant '==' instead of '='? 1 1 36\n'dict comprehension' is an illegal expression for augmented assignment 1 1 36\ncannot assign to list comprehension here. Maybe you meant '==' instead of '='? 1 1 22\n'list comprehension' is an illegal expression for augmented assignment 1 1 22\ncannot assign to set comprehension here. Maybe you meant '==' instead of '='? 1 1 22\n'set comprehension' is an illegal expression for augmented assignment 1 1 22\ncannot assign to generator expression 1 1 22\n'generator expression' is an illegal expression for augmented assignment 1 1 22\n",
    );
  });
  it("retains source ranges and text for Unicode, nested and multiline errors", async () => {
    await check(
      String.raw`for source in ["{x: x\n for x in range(4)}  = 2", "α = {β for β in []} = 3", "for [x for x in a] in b: pass","del (x for x in a)","x = [(z for z in zs)] = [[1]]", "({x:x for x in xs}) = 4","[x for x in xs][0] = 4","[π * 23 for π in\n a] = 2","[x for x in\n a] += 4"]:
    try: compile(source, "source.py", "exec")
    except SyntaxError as e: print(e.msg, e.lineno, e.offset, e.end_lineno, e.end_offset, repr(e.text),len(e.args))
    else: print("ok")
`,
      "cannot assign to dict comprehension here. Maybe you meant '==' instead of '='? 1 1 2 6 '{x: x' 2\ncannot assign to set comprehension 1 5 1 20 'α = {β for β in []} = 3\\n' 2\ncannot assign to list comprehension 1 5 1 19 'for [x for x in a] in b: pass\\n' 2\ncannot delete generator expression 1 5 1 19 'del (x for x in a)\\n' 2\ncannot assign to generator expression 1 6 1 21 'x = [(z for z in zs)] = [[1]]\\n' 2\ncannot assign to dict comprehension here. Maybe you meant '==' instead of '='? 1 2 1 19 '({x:x for x in xs}) = 4\\n' 2\nok\ncannot assign to list comprehension here. Maybe you meant '==' instead of '='? 1 1 2 3 '[π * 23 for π in' 2\n'list comprehension' is an illegal expression for augmented assignment 1 1 2 4 '[x for x in' 2\n",
    );
  });
  it("propagates the error from the second iterable without advancing the outer loop", async () => {
    await check(
      `class Broken:
    def __iter__(self): return self
    def __next__(self): raise ValueError("next")
calls=[]
def items(i):
    calls.append(i)
    return Broken()
try: values={x:y for x in range(3) for y in items(x)}
except ValueError as exc: print(exc, calls)
`,
      "next [0]\n",
    );
  });
});
