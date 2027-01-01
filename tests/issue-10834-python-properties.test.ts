// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10834) `@property`, `@staticmethod` and `@classmethod`. `properties.py`, which `issue-9491-python-frontend.test.ts` runs, compares them with CPython. */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

const inClass = (members: string, rest = ""): string =>
  `class A:\n${members
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n")}\n${rest}`;
const X = "@property\ndef x(self) -> int: return 1\n";

it.each([
  ["a change without a setter", inClass(X, "A().x = 2"), /'x' cannot be changed/],
  [
    "a setter for another type",
    inClass(`${X}@x.setter\ndef x(self, v: float) -> None: pass`),
    /gives int and takes float/,
  ],
  ["a setter without a property", inClass("@x.setter\ndef x(self, v: int) -> None: pass"), /no property 'x' in front/],
  ["a deleter", inClass(`${X}@x.deleter\ndef x(self) -> None: pass`), /decorators are not supported/],
  ["a property that gives nothing", inClass("@property\ndef x(self) -> None: pass"), /has to return a value/],
  [
    "a property with an argument",
    inClass("@property\ndef x(self, y: int) -> int: return y"),
    /takes the instance alone/,
  ],
  ["a property and a method", inClass(`${X}def x(self) -> int: return 2`), /a property and a method/],
  ["a property and a field", inClass(`x: int\n${X}`), /a field and a method/],
  ["a property twice", inClass(X + X), /defined twice/],
  [
    "a class method without a parameter",
    inClass("@classmethod\ndef f() -> int: return 1"),
    /a parameter for the class/,
  ],
  ["another value for cls", inClass("@classmethod\ndef f(cls) -> None: cls = 3"), /'cls' is the class here/],
  [
    "a variable like the class",
    inClass("@classmethod\ndef f(cls) -> list[int]: return [A for A in [1]]"),
    /'A' is the/,
  ],
  [
    "two decorators",
    inClass("@staticmethod\n@property\ndef f() -> int: return 1"),
    /decorators are not supported|needs a/,
  ],
  [
    "a field that `__init__` reads before a setter with a `return` gives it a value",
    `class A:
    def __init__(self) -> None:
        self.x = 1
        self._x = 2
    @property
    def x(self) -> int: return self._x
    @x.setter
    def x(self, v: int) -> None:
        if v: return
        self._x = v`,
    /may have no value here/,
  ],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});
