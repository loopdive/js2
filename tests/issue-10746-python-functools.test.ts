// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10746) `functools`. `functools-functions.py`, which `issue-9491-python-frontend.test.ts` runs, compares what it does
 * with CPython.
 */
import { expect, it } from "vitest";
import { compilePython } from "../src/compiler/python-program.js";

const IMPORT = "from functools import cache, cmp_to_key, lru_cache, partial, reduce\n";

it.each([
  ["another function of the module", "from functools import wraps", /functools.wraps is not supported/],
  [
    "a list as an argument",
    "@cache\ndef f(x: list[int]) -> int: return 1",
    /line 2, .*list\[int\] as the type of a key/,
  ],
  ["a cached function without a result", "@cache\ndef f(x: int): print(x)", /f\(\) has to declare what it returns/],
  ["a cached parameter without a type", "@cache\ndef f(x) -> int: return 1", /'x' needs a type for the cache/],
  ["a maxsize that is no number", "N = 3\n@lru_cache(N)\ndef f(x: int) -> int: return 1", /maxsize has to be a number/],
  ["typed=True", "@lru_cache(typed=True)\ndef f(x: int) -> int: return 1", /typed=True is not supported/],
  [
    "a cached function twice",
    "@cache\ndef f() -> int: return 1\n@cache\ndef f() -> int: return 2",
    /'f' is defined twice/,
  ],
  ["a second decorator", "@cache\n@cache\ndef f(x: int) -> int: return 1", /decorators are not supported/],
  ["a cached method", "class A:\n    @cache\n    def f(self) -> int: return 1", /decorators are not supported/],
  ["cache as a function", "def f(x: int) -> int: return 1\ng = cache(f)", /in front of a function/],
  ["cmp_to_key elsewhere", "k = cmp_to_key(lambda a, b: a - b)", /as the key of sorted\(\) and sort\(\)/],
  ["the keys of a dictionary beside a set", "print({1: 1}.keys() == {1})", /'==' between dict_keys and set/],
  ["too many arguments of a partial function", "def f(x: int) -> int: return x\npartial(f, 1)(2)", /takes 1 arguments/],
])("refuses %s", (_, source, message) => {
  const whole = source.startsWith("from") ? source : IMPORT + source;
  expect(() => compilePython(whole, { backend: "wasmgc" })).toThrow(message);
});
