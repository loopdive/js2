// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10810) `__eq__` for any value and `__hash__`. `equality.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython, runPython } from "../src/compiler/python-program.js";

const withMethods = (methods: string, rest = ""): string =>
  `class A:\n    def __init__(self, x: int) -> None:\n        self.x = x\n${methods}\n${rest}`;
const equality = (body: string, other = "object"): string =>
  `    def __eq__(self, other: ${other}) -> bool:\n${body
    .split("\n")
    .map((line) => `        ${line}`)
    .join("\n")}`;

it.each([
  ["another value that is used", withMethods(equality("return self.x == other"), "A(1)"), /'==' between int and A/],
  [
    "another type without `object`",
    withMethods(equality("return self.x == 1", '"A"'), "A(1) == 1"),
    /between A and int/,
  ],
  [
    "NotImplemented beside no answer",
    withMethods(equality("if isinstance(other, A):\n    return NotImplemented")),
    /can end without returning/,
  ],
  [
    "None beside NotImplemented",
    withMethods(equality("if self.x:\n    return None\nreturn NotImplemented")),
    /has to be of type bool|None needs a type here/,
  ],
  [
    "a computed None beside NotImplemented",
    withMethods(equality("if not isinstance(other, A):\n    return NotImplemented\nok: bool | None = None\nreturn ok")),
    /has to be of type bool/,
  ],
  ["NotImplemented inside of a value", withMethods(equality("return not NotImplemented")), /NotImplemented/],
  ["a key without a hash", withMethods(equality("return True"), "{A(1): 2}"), /A as the type of a key/],
  ["hash in other code", "print(hash(1))", /only supported in a __hash__/],
  [
    "the hash of a list",
    withMethods("    def __hash__(self) -> int:\n        return hash([self.x])", "{A(1)}"),
    /a value of type list\[int\] has no hash/,
  ],
  [
    "two kinds of __hash__",
    "from dataclasses import dataclass\n@dataclass(unsafe_hash=True)\nclass A:\n    x: int\n    def __hash__(self) -> int:\n        return 1",
    /a __hash__ of its own/,
  ],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});

it("finds tuples of equal numbers by their hash", async () => {
  const source = `
class Key:
    def __init__(self, x: int) -> None:
        self.x = x
    def __eq__(self, other: "Key") -> bool:
        print("asked")
        return self.x == other.x
    def __hash__(self) -> int:
        return hash((self.x, self.x))
print(len({Key(x) for x in range(100)}))`;
  expect((await runPython(compilePython(source, { backend: "wasmgc" }))).output).toBe("100\n");
});
