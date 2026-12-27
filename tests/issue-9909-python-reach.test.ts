// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9909 — `reachOfFiles` for packages with Python files. */
import { describe, expect, it } from "vitest";
import { type CodeReach, reachOfFiles } from "../src/reach/package-reach.js";

/** What the files reach, where `index.py` is what other code loads. */
function reachOf(texts: Record<string, string>): CodeReach {
  const target = (specifier: string) => {
    const file = Object.keys(texts).find((name) => name.replace(/\.\w+$/, "") === specifier.replace(/^\.\//, ""));
    return file === undefined ? undefined : { file };
  };
  const files = new Map(Object.entries(texts).map(([name, text]) => [name, { name, text, target }]));
  return reachOfFiles({ files, entries: new Set(["index.py"]) }, true);
}

const linesOf = (text: string): string[] => {
  const { reaches, unknown } = reachOf({ "index.py": text });
  return [...reaches, ...unknown.map(({ what, at }) => `unknown: ${what} (${at})`)];
};

describe("#9909 — what Python code reaches", () => {
  it.each([
    ["def f(x: float) -> float:\n    return x * 2\n", []],
    ["import math\ndef f(x: float) -> float:\n    return math.sqrt(x)\n", []],
    ["from __future__ import annotations\nx = 1\n", []],
    ["print(1)\n", ["input and output: print"]],
    ["def f():\n    return open('x')\n", ["files: open"]],
    ["import os\n", ["environment: module os"]],
    ["from os.path import join\n", ["environment: module os.path"]],
    ["import urllib.request as r\n", ["network: module urllib.request"]],
    ["from subprocess import run\n", ["programs: module subprocess"]],
    ["import someone\n", ["other: module someone"]],
    ["f = eval\n", ["code: eval"]],
    ["f = [lambda x: open(x)]\n", ["files: open"]],
    // A parameter or a variable of a function hides the built-in function, one of the module may not yet have its value.
    ["def f(open: float) -> float:\n    return open\n", []],
    ["def f() -> float:\n    input = 1.0\n    return input\n", []],
    ["x = open\nopen = 1\n", ["files: open"]],
    ["x = f.__globals__\n", ["unknown: reads __globals__ (index.py:1)"]],
    ["x = __loader__\n", ["unknown: reads __loader__ (index.py:1)"]],
    ["x = g.gi_frame.f_builtins\n", ["unknown: reads f_builtins (index.py:1)", "unknown: reads gi_frame (index.py:1)"]],
    ["from typing import Final\n", []],
    ["from typing import sys\n", ["code: module sys"]],
    ["import typing\nx = typing.sys\n", ["code: module sys"]],
    // Defaults and decorators belong to the code around the function.
    ["def f(open=open):\n    return open\n", ["files: open"]],
    ["f = lambda eval=eval: eval\n", ["code: eval"]],
    ["@open\ndef f(open):\n    return open\n", ["files: open"]],
    ["def f(open):\n    def g():\n        global open\n        return open\n    return g\n", ["files: open"]],
    ["from .gone import f\n", ["unknown: loads .gone, which is not in the build (index.py:1)"]],
    ["x = 1\ndef (\n", ["unknown: js2 cannot parse the file (index.py:2)"]],
  ])("%j", (text, lines) => {
    expect(linesOf(text)).toEqual(lines);
  });

  it("a TypeScript file that Python imports counts", () => {
    const { reaches, unknown } = reachOf({
      "index.py": "from .send import send\nsend(1.0)\n",
      "send.ts":
        "const to = globalThis;\nexport function send(x: number): void { to.fetch('https://a.example/' + x); }",
    });
    expect({ reaches, unknown }).toEqual({ reaches: ["network: fetch"], unknown: [] });
  });
});
