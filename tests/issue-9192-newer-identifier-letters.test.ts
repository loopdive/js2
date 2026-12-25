// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9192 — names may hold letters of a Unicode version that is newer than TypeScript's tables. U+088F, U+A7CE and
// U+10940 are letters, U+1ACF is a combining mark, all since Unicode 17.
import { describe, expect, it } from "vitest";
import { parseNewerLetters } from "../src/checker/newer-identifier-letters.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

const parse = (text: string) =>
  parseNewerLetters("test.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS) as ts.SourceFile & {
    parseDiagnostics: readonly ts.Diagnostic[];
  };

function names(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("#9192 letters newer than TypeScript's tables", { timeout: 240_000 }, () => {
  it("agrees with node on variables, properties and private names", async () => {
    await agreesWithNode(
      `var \u088f = 1, x\u1acf = 2, \u{10940} = 3;
       class C { #\u088f = 4; #\u{10940} = 5; #\\u{A7CE}\\u1ACF = 6; m() { return this.#\\u088F + "" + this.#\u{10940} + this.#\ua7ce\u1acf; } }
       var o = { \u088f: 7, \\u{10940}: 8 };
       function f\ua7ce() {}
       var out = [\\u088F, x\u1acf, \u{10940}, new C().m(), o["\u088f"], o.\u{10940}, Object.keys(o).join(), f\ua7ce.name,
         f\ua7ce.toString(), "\u088f\\u1ACF".length, /[\u088f]/.test("\u088f"), \`\ua7ce\`].join("|");`,
    );
  });

  it("keeps positions, strings, comments and the text of the file", () => {
    const text = `/* \u088f */ let \u088fa\\u{1acf} = "\u{10940}\\u088f"; // \u1acf`;
    const file = parse(text);
    expect(file.parseDiagnostics).toEqual([]);
    expect(file.text).toBe(text);
    expect(names(file)).toEqual(["\u088fa\u1acf"]);
    const [declaration] = (file.statements[0] as ts.VariableStatement).declarationList.declarations;
    expect(declaration!.name.getText(file)).toBe("\u088fa\\u{1acf}");
    expect((declaration!.initializer as ts.StringLiteral).text).toBe("\u{10940}\u088f");
  });

  it.each(["var \u1acf;", "class C { #\\u1ACF; }", "var a\u2e2f;", "var \\u{110000};", "var \u088f \u088f;"])(
    "refuses %s",
    async (source) => {
      expect(await refusal(source, runnerOptions())).not.toBe("");
    },
  );
});
