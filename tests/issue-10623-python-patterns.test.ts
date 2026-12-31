// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

describe.each(["linear", "wasmgc"] as const)("Python structural patterns on %s", (backend) => {
  const compile = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend });
  async function check(text: string, output: string) {
    expect(await runPython(compile(text))).toMatchObject({ output, error: undefined });
  }

  it("evaluates the subject once and commits captures before the guard", async () => {
    await check(
      `match: int = 0
case = []
def produce():
    case.append(1)
    return (3, 5)
match produce():
    case [match, 0]:
        print("unexpected")
    case [a, b] if a == 0:
        print("guard")
    case (3 | 4, c) as pair:
        print(match, a, b, pair, c, case)
`,
      "0 3 5 (3, 5) 5 [1]\n",
    );
  });
  it("distinguishes mappings from sequences and avoids missing-key factories", async () => {
    await check(
      `from collections import defaultdict, UserDict, UserList
class Log(dict):
    def get(self, k, default=None):
        print("get", k)
        return 9
d = defaultdict(list, x=1)
for obj in (d, UserDict(a=3, b=4), Log(a=2, b=6), UserList([2,3,4]), range(5), "abc", b"xyz"):
    match obj:
        case {"a": int(n), **rest}:
            print(n, rest)
        case [first, *middle, last]:
            print(first, middle, last)
        case _:
            print("other")
print(len(d), d["a"], len(d))
try:
    match Log(b=6):
        case {"a": n, **rest}: print("unexpected")
except KeyError:
    print("missing")
`,
      "other\n3 {'b': 4}\nget a\n9 {'b': 6}\n2 [3] 4\n0 [1, 2, 3] 4\nother\nother\n1 [] 2\nget a\nmissing\n",
    );
  });
  it("checks positional patterns and registered sequence types", async () => {
    await check(
      `from dataclasses import dataclass
from enum import Enum, IntEnum
from array import array
class Kind(Enum):
    A = 1
    alias = 1
class Flag(IntEnum):
    ON = 1
@dataclass
class Entry:
    tag: Kind
    data: array
v = array("h", [1,2,3])
match Entry(Kind(1), v):
    case Entry(Kind.alias, [Flag.ON, *xs]):
        print(xs, Kind.A is Kind.alias, v.itemsize, v.tolist())
`,
      "[2, 3] True 2 [1, 2, 3]\n",
    );
  });
  it("parses known source once and distinguishes syntax from runtime errors", async () => {
    await check(
      `for p in ("[x, x]", "[x] | [y]", "{True: a, 1.0: b}", "0 | _ | 1"):
    try:
        compile("match x:\\n    case " + p + ": pass", "case.py", "exec")
    except SyntaxError:
        print("syntax")
ns = {"x": (3, 5)}
code = compile("match x:\\n    case a, b: total = a + b", "sum.py", "exec")
exec(code, ns)
print(eval(compile("total * 2", "twice.py", "eval"), ns))
`,
      "syntax\nsyntax\nsyntax\nsyntax\n16\n",
    );
  });
  it("uses the first collection base and follows late ABC registration", async () => {
    await check(
      `from collections.abc import Mapping, Sequence
class Base:
    def __len__(self): return 1
    def __getitem__(self, k): return 7
    def __iter__(self): return iter((7,))
    def get(self, k, default=None): return 5
class Sub(Base): pass
def classify(x):
    match x:
        case {"k": n}: return ("mapping", n)
        case [n]: return ("seq", n)
        case _: return "other"
obj = Sub()
print(classify(obj))
Sequence.register(Base)
print(classify(obj))
class Both(Base, Mapping): pass
print(classify(Both()))
`,
      "other\n('seq', 7)\n('seq', 7)\n",
    );
  });
  it("does not turn unsupported compiler features into syntax errors", () => {
    expect(() =>
      compile(`try:
    compile("assert True", "case.py", "exec", optimize=1)
except SyntaxError:
    print("wrong")
`),
    ).toThrow(/default feature version and optimization/);
  });
});
