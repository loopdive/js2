// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10775) `enum`. `enums.py`, which `issue-9491-python-frontend.test.ts` runs, compares what it does with CPython. */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

const CLASS = "from enum import Enum, IntEnum, auto, unique\nclass C(Enum):\n    A = 1\n    B = 2\n";
const DATA = "from dataclasses import dataclass\n@dataclass\n";

it.each([
  ["another part of the module", "from enum import Flag", /enum.Flag is not supported/],
  ["a name that is no member", `${CLASS}print(C.X)`, /line 5, column 7: C.X is not supported/],
  ["a change of the class", `${CLASS}C.A = 3`, /an enum cannot be changed/],
  ["a change of a member", `${CLASS}C.A.value = 3`, /a member of an enum cannot be changed/],
  ["a call with two values", `${CLASS}C(1, 2)`, /C\(\) takes the value of a member alone/],
  ["a value of another type", `${CLASS}C("x")`, /has to be of type int, not str/],
  ["an order", `${CLASS}print(C.A < C.B)`, /'<' between C and C/],
  ["a calculation", `${CLASS}print(C.A + 1)`, /'\+' between C and int/],
  ["a variable of the same name", `${CLASS}print([C for C in [1]])`, /'C' is an enum and a variable/],
  ["a parameter of the same name", `${CLASS}def f(C: int) -> int: return C`, /'C' is an enum and a variable/],
  ["a class that extends it", `${CLASS}class D(C): pass`, /extends another one/],
  ["a value that is no constant", `${CLASS}class D(Enum):\n    A = [1]`, /has to be a constant/],
  ["a text in an IntEnum", `${CLASS}class D(IntEnum):\n    A = "a"`, /has to be of type int/],
  ["a value twice behind @unique", `${CLASS}@unique\nclass D(Enum):\n    A = 1\n    B = 1`, /duplicate values.*B -> A/],
  ["auto() behind a text", `${CLASS}class D(Enum):\n    A = "a"\n    B = auto()`, /behind a value that is no int/],
  ["a handler of the same name", `${CLASS}try: pass\nexcept ValueError as C: pass`, /'C' is an enum and a variable/],
  ["a function of the same name", `${CLASS}def C() -> None: pass`, /'C' is an enum and a variable/],
  ["a field from further down", `${DATA}class D:\n    c: "C" = C.A\n${CLASS}`, /'C' is not defined yet/],
  ["the name mro", `${CLASS}class D(Enum):\n    mro = 1`, /the name 'mro'/],
  [
    "an own order of numbers",
    `${CLASS}class D(IntEnum):\n    A = 1\n    def __lt__(self, o: "D") -> bool: return True`,
    /'__lt__'/,
  ],
  [
    "a member with a text of its own as a number",
    `${CLASS}class D(int, Enum):\n    A = 1\nx: int = D.A`,
    /write '.value' behind it/,
  ],
  ["the greater one of it and a number", `${CLASS}class D(int, Enum):\n    A = 1\nmax(D.A, 1)`, /numbers of one type/],
  ["a default from further down", `def f(c: "C" = C.A) -> None: pass\n${CLASS}`, /'C' is not defined yet/],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});
