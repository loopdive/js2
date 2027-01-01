// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10869) `match` in typed Python. `matches.py`, which `issue-9491-python-frontend.test.ts` runs, compares it with CPython. */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

const inMatch = (type: string, cases: string, before = ""): string =>
  `${before}def f(x: ${type}) -> int:\n    match x:\n${cases
    .split("\n")
    .map((line) => `        ${line}`)
    .join("\n")}\n`;
const POINT = "class P:\n    def __init__(self, x: int) -> None:\n        self.x = x\n";

it.each([
  ["no case for a value", inMatch("int | str", "case int(): return 1"), /can end without returning/],
  [
    "no case for a member",
    inMatch("K", "case K.A: return 1", "from enum import Enum\nclass K(Enum):\n    A = 1\n    B = 2\n"),
    /can end without returning/,
  ],
  [
    "an argument without __match_args__",
    inMatch("P", "case P(1): return 1\ncase _: return 2", POINT),
    /accepts 0 positional/,
  ],
  [
    "a pattern beside a 'len' of the program",
    inMatch("list[int]", "case [a]: return a\ncase _: return 2", "def len(x: list[int]) -> int: return 1\n"),
    /needs 'len' is not supported/,
  ],
  ["two arguments of int", inMatch("int", "case int(1, 2): return 1\ncase _: return 2"), /accepts 1 positional/],
  ["a field that is missing", inMatch("P", "case P(z=1): return 1\ncase _: return 2", POINT), /no field 'z'/],
  [
    "a pattern for a deque",
    inMatch("deque[int]", "case [a]: return a\ncase _: return 2", "from collections import deque\n"),
    /deque/,
  ],
  [
    "a capture that not every case gives",
    inMatch("int", "case 1: pass\ncase y: pass").concat("    return y"),
    /'y' may have no value here/,
  ],
])("refuses %s", (_, source, message) => {
  expect(() => compilePython(source, { backend: "wasmgc" })).toThrow(message);
});
