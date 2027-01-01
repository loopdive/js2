// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10110) Hot code of a Python session is compiled, and answers what the interpreter does. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileSessionCode } from "../src/compiler/python-session.js";
import { PythonSession, type SessionHost } from "../packages/frontend-python/src/interactive/session.js";

const recorded = (name: string): readonly string[] =>
  readFileSync(new URL(`fixtures/python/prompt/${name}.txt`, import.meta.url), "utf8")
    .split("\n====\n")
    .slice(0, -1);

/** A session that compiles everything that runs twice. `notes` has each loop and function that was compiled, or why not. */
function started(host: Partial<SessionHost> = {}) {
  let output = "";
  const notes: string[] = [];
  const session = new PythonSession({
    print: (text) => (output += text),
    find: () => undefined,
    compile: compileSessionCode,
    isEager: true,
    note: (code, reason) => notes.push(`${code.kind}: ${reason ?? "compiled"}`),
    ...host,
  });
  const enter = (command: string): string => {
    output = "";
    const { error } = session.enter(command);
    return output + (error === undefined ? "" : `!${error}`);
  };
  return { enter, notes };
}

describe("compiled code of a Python session", () => {
  it.each(["session", "hot"])("answers what CPython answers: %s.txt", (name) => {
    const { enter, notes } = started();
    const expected = recorded(name);
    const answers = expected.map((each) => {
      const [command] = each.split("\n-->\n");
      return `${command}\n-->\n${enter(command!).replace(/0x[0-9a-f]+/g, "0x")}`;
    });
    expect(answers).toEqual(expected);
    if (name === "hot") expect(notes.filter((each) => each.endsWith("compiled")).length).toBeGreaterThan(25);
  });

  it("uses a changed function from the next call on", () => {
    const { enter, notes } = started();
    enter("def one(x): return x + 1");
    enter("def two(x): return one(x) * 2");
    expect(enter("two(1), two(2)")).toBe("(4, 6)\n");
    enter("def one(x): return x - 1");
    expect(enter("two(1), two(2)")).toBe("(0, 2)\n");
    expect(notes).toEqual(["function: compiled", "function: compiled"]);
  });

  it("changes nothing in a part that raises, so that the interpreter does it again", () => {
    const { enter } = started();
    enter("seen = []");
    expect(enter("for i in range(1000):\n    seen.append(i)\n    1 // (i - 700)")).toContain("!ZeroDivisionError");
    expect(enter("len(seen), i")).toBe("(701, 700)\n");
  });

  it("stops at Ctrl-C and keeps the passes before it", () => {
    let asked = 0;
    const { enter, notes } = started({ isInterrupted: () => ++asked === 200 });
    enter("i = 0");
    expect(enter("while True: i += 1")).toBe("!KeyboardInterrupt");
    expect(notes).toEqual(["while: compiled"]);
    expect(enter("i > 100000")).toBe("True\n");
  });

  it("lets code catch Ctrl-C", () => {
    let asked = 0;
    const { enter, notes } = started({ isInterrupted: () => ++asked === 200 });
    enter("i = 0");
    enter("def count():\n    global i\n    while True: i += 1");
    enter("def caught():\n    try:\n        count()\n    except KeyboardInterrupt:\n        return i > 1000");
    expect(enter("caught()")).toBe("True\n");
    expect(notes).toContain("while: compiled");
  });

  it("knows the library's math", () => {
    const { enter, notes } = started();
    enter("import math");
    enter("r = 0.0");
    enter("for i in range(9): r += math.sqrt(i)");
    expect(notes).toEqual(["for: compiled"]);
  });

  it("compiles only what takes long enough", () => {
    const { enter, notes } = started({ isEager: false });
    enter("total = 0");
    enter("for i in range(20): total += i");
    expect(notes).toEqual([]);
    enter("for i in range(300000): total += i % 7");
    expect(notes).toEqual(["for: compiled"]);
    expect(enter("total")).toBe("900187\n");
  });
});
