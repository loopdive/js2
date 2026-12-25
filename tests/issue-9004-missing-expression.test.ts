// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9004: an expression that is missing in the source is an error at its place, on both paths.
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { compile } from "../src/index.js";
import { ts } from "../src/ts-api.js";

/** `¦` marks where the expression is missing. The error is at the end of the token before it. */
const MISSING = [
  "let x = ¦;",
  "var x = ¦;",
  "const x = ¦;",
  "var a = 1, b = ¦;",
  "x = ¦;",
  "x = y = ¦;",
  "1 + ¦;",
  "(function () { return 1 + ¦; });",
  "(function (a = ¦) {});",
  "(class { x = ¦; });",
  "({ a: ¦});",
  "({ [¦]: 1 });",
  "[...¦];",
  "() => ¦;",
  "while (¦) {}",
  "do {} while (¦);",
  "for (x of ¦) {}",
  "for (x in ¦) {}",
  "with (¦) {}",
  "a ? ¦: 1;",
  "a ? 1 : ¦;",
  "`${¦}`;",
  "`a${1}b${¦}`;",
  "switch (¦) {}",
  "throw ¦;",
  "new ¦;",
  "!¦;",
];

const errors = (source: string) =>
  detectEarlyErrors(ts.createSourceFile("a.js", source, ts.ScriptTarget.Latest, true), { scriptGoal: true });

describe("#9004 a missing expression", () => {
  it.each(MISSING)("%s", (marked) => {
    const source = marked.replace("¦", "");
    expect(() => new Script(source)).toThrow(SyntaxError);
    const [error] = errors(source);
    expect(error).toMatchObject({ message: "Expression expected", severity: "error", line: 1 });
    expect(error!.column).toBe(marked.slice(0, marked.indexOf("¦")).trimEnd().length + 1);
  });

  it("does not count parts that may be left out", () => {
    const source =
      "for (;;) break; var [, a, , b] = [, 1, ,]; f(1,); (function () { return; }); switch (1) { case 1: } ; if (1) ; await; `` ;";
    expect(() => new Script(source)).not.toThrow();
    expect(errors(source)).toEqual([]);
  });

  it.each([
    ["a.js", false],
    ["a.ts", false],
    ["a.js", true],
    ["a.ts", true],
  ])("is not compiled (%s, ir: %s)", async (fileName, ir) => {
    const result = await compile("let x = ;\nconsole.log(x);", { fileName, ir });
    expect(result.success).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ message: "Expression expected", severity: "error" }),
    );
  });
});
