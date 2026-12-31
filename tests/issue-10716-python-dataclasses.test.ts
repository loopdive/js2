// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10716) `@dataclass` in typed Python. `data-classes.py`, which `issue-9491-python-frontend.test.ts` runs, compares what
 * it does with CPython.
 */
import { describe, expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";
import { compileMulti } from "../src/index.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const IMPORT = "from dataclasses import dataclass, field, replace\n";

it.each([
  [
    "a default that all instances would share",
    "@dataclass\nclass A:\n    b: list[int] = []",
    /a default has to be a number/,
  ],
  [
    "the order of the defaults",
    "@dataclass\nclass A:\n    b: int = 1\n    c: int",
    /line 5, .*non-default argument 'c' follows/,
  ],
  ["order without eq", "@dataclass(order=True, eq=False)\nclass A:\n    b: int", /eq must be true if order is true/],
  ["an unknown option", "@dataclass\nclass A:\n    b: int = field(metadata={})", /'metadata' is not supported/],
  [
    "a field without a value",
    "@dataclass\nclass A:\n    b: int = field(init=False)",
    /'b' needs a value from __post_init__/,
  ],
  [
    "a variable that is a field too",
    "@dataclass\nclass A:\n    b: int\n    c: int = field(init=False)\n    def __post_init__(self) -> None:\n        b = 1\n        self.c = b",
    /another name for its variable 'b'/,
  ],
  ["a class without a hash as a key", "@dataclass\nclass A:\n    b: int\nprint({A(1)})", /A as the type of an element/],
  [
    "a field without a hash",
    "@dataclass(frozen=True)\nclass A:\n    b: list[int]\nprint({A([1]): 1})",
    /A as the type of a key/,
  ],
  [
    "a factory that can change",
    "@dataclass\nclass R:\n    v: int = 0\n    def new(self) -> int:\n        return 1\nr = R()\n@dataclass\nclass A:\n    b: int = field(default_factory=r.new)",
    /a default_factory has to be a function/,
  ],
  [
    "a factory that comes later",
    "@dataclass\nclass A:\n    b: int = field(default_factory=later)\ndef later() -> int:\n    return 1",
    /a default_factory has to be a function/,
  ],
  [
    "an async __post_init__",
    "@dataclass\nclass A:\n    b: int = field(init=False)\n    async def __post_init__(self) -> None:\n        self.b = 1",
    /async functions/,
  ],
  [
    "an own __eq__ with a value of another type",
    'class A:\n    def __eq__(self, other: "A") -> bool:\n        return True\nprint(A() == 1)',
    /'==' between A and int/,
  ],
  [
    "another decorator",
    "def d(c: int) -> int:\n    return c\n@d\nclass A:\n    b: int",
    /decorators are not supported/,
  ],
  ["replace of anything else", "print(replace(1))", /replace\(\) of a value of type int/],
  ["field outside of a class", "print(field())", /field\(\) is only supported in front of or in a class/],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(IMPORT + source, { backend: "wasmgc" })).toThrow(message);
});

describe.each(["wasmgc", "linear"] as const)("dataclasses on %s", (backend) => {
  it("reports a write to an instance that does not change", async () => {
    const source = `${IMPORT}@dataclass(frozen=True)\nclass A:\n    b: int\na = A(1)\na.b = 2`;
    expect(await runPython(compilePython(source, { backend }))).toMatchObject({
      error: "dataclasses.FrozenInstanceError: cannot assign to field 'b'",
    });
  });

  it("gives TypeScript the class with its defaults", async () => {
    const python = `${IMPORT}@dataclass
class A:
    x: float
    tags: list[str] = field(default_factory=lambda: ["a"])
    def add(self, tag: str) -> "A":
        self.tags.append(tag)
        return self

@dataclass(frozen=True)
class B:
    x: float = 0.5

def same(a: A, b: A) -> bool:
    return a == b
`;
    const main = `import { A, B, same } from "./program.py";
const [one, other] = [new A(1.5), new A(1.5, ["a"])];
console.log(String(one), same(one, other), one.add("b").tags.join(), same(one, other), String(new B()));
try { new B(1).x = 2; } catch (error) { console.log(String(error)); }`;
    const target = backend === "wasmgc" ? "standalone" : "linear";
    const files = { "main.ts": main, "program.py": python };
    const { binary, errors } = await compileMulti(files, "main.ts", { target, ir: true });
    expect(errors).toEqual([]);
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect(printedText(instance.exports)).toBe(`A(x=1.5, tags=['a']) true a,b false B(x=0.5)
dataclasses.FrozenInstanceError: cannot assign to field 'x'
`);
  });
});
