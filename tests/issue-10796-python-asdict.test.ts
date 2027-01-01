// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10796) `asdict`. `asdict.py`, which `issue-9491-python-frontend.test.ts` runs, compares what it does with CPython. */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

const IMPORTS = "from dataclasses import asdict, dataclass\nfrom enum import Enum\n";
const withField = (type: string, value: string, before = ""): string =>
  `${IMPORTS}${before}@dataclass\nclass A:\n    x: ${type}\nasdict(A(${value}))`;

it.each([
  ["a tuple", withField("tuple[int, int]", "(1, 2)"), /a value of type tuple\[int, int\] inside/],
  ["a set", withField("set[int]", "{1}"), /a value of type set\[int\] inside/],
  ["keys that are no texts", withField("dict[int, str]", '{1: "a"}'), /a value of type dict\[int, str\] inside/],
  ["the member of an enum", withField("C", "C.A", "class C(Enum):\n    A = 1\n"), /a value of type C inside/],
  ["an instance of another class", withField("C", "C()", "class C:\n    pass\n"), /a value of type C inside/],
  ["a number", `${IMPORTS}asdict(1)`, /asdict\(\) of a value of type int/],
  ["a member itself", `${IMPORTS}class C(Enum):\n    A = 1\nasdict(C.A)`, /asdict\(\) of a value of type C/],
  [
    "another dictionary",
    `${IMPORTS}@dataclass\nclass A:\n    x: int\nasdict(A(1), dict_factory=dict)`,
    /'dict_factory'/,
  ],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});
