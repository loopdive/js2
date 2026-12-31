// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10090) Python at a prompt. `fixtures/python/prompt/session.txt` has CPython 3.13's answers, recorded by `record.py`. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { needsMore } from "../src/frontend/python/interactive/input.js";
import { PythonSession } from "../src/frontend/python/interactive/session.js";

const SESSION = readFileSync(new URL("fixtures/python/prompt/session.txt", import.meta.url), "utf8");

/** A session as a function that gives what a command prints, with its error behind "!". */
function started(files: Readonly<Record<string, string>> = {}, isInterrupted?: () => boolean) {
  let output = "";
  const session = new PythonSession({
    print: (text) => (output += text),
    find: (name) => (files[name] === undefined ? undefined : { name: `${name}.py`, text: files[name] }),
    isInterrupted,
  });
  return (command: string): string => {
    output = "";
    const { error, exitCode } = session.enter(command);
    return output + (error === undefined ? "" : `!${error}`) + (exitCode === undefined ? "" : `(over ${exitCode})`);
  };
}

describe("Python at a prompt", () => {
  it("answers what CPython answers", () => {
    const enter = started();
    const recorded = SESSION.split("\n====\n").slice(0, -1);
    const answers = recorded.map((each) => {
      const [command] = each.split("\n-->\n");
      return `${command}\n-->\n${enter(command!).replace(/0x[0-9a-f]+/g, "0x")}`;
    });
    expect(answers).toEqual(recorded);
  });

  it.each([
    ["2 ** 64", "an int beyond 2**53 - 1 is not supported"],
    ["9007199254740993", "an int beyond 2**53 - 1 is not supported"],
    ["{100, 1, 50}", "the order of this set is not supported: use sorted()"],
    ["import json\njson.dumps(1)", "the module 'json' is not supported"],
    ["'\u{1f600}'.title()", "this method with a character beyond U+FFFF is not supported"],
  ])("says what js2 does not support, and goes on: %s", (command, message) => {
    const enter = started();
    expect(enter(command)).toContain(`!js2: `);
    expect(enter(command)).toContain(message);
    expect(enter("1 + 1")).toBe("2\n");
  });

  it("keeps what a command did before its error", () => {
    const enter = started();
    expect(enter("x = [1]\nx.append(2)\n1 / 0\nx.append(3)")).toBe("!ZeroDivisionError: division by zero");
    expect(enter("x")).toBe("[1, 2]\n");
  });

  it.each([
    ["exit()", "(over 0)"],
    ["exit(3)", "(over 3)"],
    ["exit('bye')", "!bye(over 1)"],
    ["return 5", "!SyntaxError: 'return' outside function"],
    ["break", "!js2: line 1, column 1: 'break' outside loop"],
  ])("ends or not: %s", (command, expected) => {
    expect(started()(command)).toBe(expected);
  });

  it("does not call a value that is too large a recursion", () => {
    const enter = started();
    expect(enter("def f(x): return f'{x:.150f}'\nf(1.5)")).toMatch(/^!js2: /);
  });

  it("refuses a generator again that it has refused", () => {
    const enter = started();
    enter("def g():\n    yield 2 ** 64\nit = g()");
    const [first, second] = [enter("next(it)"), enter("next(it)")];
    expect(first).toMatch(/^!js2: /);
    expect(second).toBe(first);
  });

  it("does not guess the order of a set that has lost a large number", () => {
    expect(started()("s = {9}\ns.add(1)\ns.add(2)\ns.discard(9)\ns")).toContain("the order of this set");
  });

  it("imports files, and one with an error again", () => {
    const files: Record<string, string> = { tools: "def twice(n):\n    return n * 2\n5\n", broken: "1 / 0" };
    const enter = started(files);
    expect(enter("import tools\ntools.twice(4)")).toBe("8\n");
    expect(enter("import broken")).toBe("!ZeroDivisionError: division by zero");
    files.broken = "value = 3";
    expect(enter("import broken\nbroken.value")).toBe("3\n");
  });

  it.each([
    "while True:\n    n += 1",
    "[0 for i in range(10 ** 12)]",
    "def g():\n    while True:\n        if 0: yield 1\nnext(g())",
    "def f():\n    f()\nwhile True:\n    try:\n        f()\n    except RecursionError:\n        pass",
  ])("stops a command that somebody interrupts: %j", (command) => {
    let passes = 0;
    const enter = started({}, () => ++passes === 5000);
    expect(enter(`n = 0\n${command}`)).toBe("!KeyboardInterrupt");
    expect(enter("n + 1")).toMatch(/^\d+\n$/);
  });

  it("changes large lists and dicts without a copy for each element", () => {
    const enter = started();
    const start = performance.now();
    expect(enter("x = []\nfor i in range(100_000):\n    x.append(i)\nlen(x)")).toBe("100000\n");
    expect(enter("d = {}\nfor i in x: d[i] = i\nfor k in d: d[k] = 0\nd[99]")).toBe("0\n");
    // With copies it takes minutes.
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it.each([
    ["x = 1", false],
    ["", false],
    ["def f():", true],
    ["def f():\n    return 1", true],
    ["def f():\n    return 1\n", false],
    ["@wraps\n", false],
    ["if x: y", true],
    ["if x: y\n", false],
    ["f(1,", true],
    ["f(1,\n2)", false],
    ["'''text", true],
    ["'text", false],
    ["1 + \\", true],
    ["x = {", true],
    ["$", false],
  ])("knows whether a command goes on: %j", (text, expected) => {
    expect(needsMore(text)).toBe(expected);
  });

  it("runs in a terminal", () => {
    const input = [
      "import heapq",
      "list(heapq.merge([1, 3], [2]))",
      "def depth(n):",
      "    return 0 if n == 0 else 1 + depth(n - 1)",
      "",
      "depth(990)",
      "depth(2000)",
      "exit()",
      "1",
    ].join("\n");
    const script = fileURLToPath(new URL("../scripts/run-python.mts", import.meta.url));
    const { stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", script], { input, encoding: "utf8" });
    expect(stdout).toBe("[1, 2, 3]\n990\n");
    expect(stderr).toBe("RecursionError: maximum recursion depth exceeded\n");
  }, 60_000);
});
