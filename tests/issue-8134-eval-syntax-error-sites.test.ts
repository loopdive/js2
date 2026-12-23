// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8134 — a literal eval site whose text PerformEval rejects (a parse failure or an early error under the
// strictness and caller capabilities a direct eval inherits) throws a fresh SyntaxError wherever it sits, on the
// Prepared path. Nothing of the text runs, so it joins the program as no script, and its names keep no harness
// binding alive. Every row goes through the Prepared entry with the census's options.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { rejectsLiteralEvalText } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { exactGlobalEvalCall } from "../src/eval-call-shape.js";

const options = {
  wholeProgram: Object.freeze({ kind: "prepared-program-required" as const, version: 1 as const }),
  allowJs: true,
  fileName: "test.js",
  sourceMap: false,
  emitWat: false,
  skipSemanticDiagnostics: true,
  target: "standalone",
  inferModuleStrictArguments: false,
  scriptGoal: true,
  deferTopLevelInit: true,
  hostBridge: "always",
  trackIrOutcomes: true,
} as const;

const errorsOf = async (source: string) =>
  (await compile(source, options as never)).errors.filter((error) => error.severity === "error").map((e) => e.message);

/** Compiles and runs the program; it throws a Wasm exception when its own check fails. */
async function runs(source: string): Promise<"returned" | "threw"> {
  const result = await compile(source, options as never);
  expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
    return "returned";
  } catch (error) {
    expect(error).toBeInstanceOf(WebAssembly.Exception);
    return "threw";
  }
}

/** The first call of `source` in an eval call's shape. */
function firstCall(source: string): ts.CallExpression {
  let found: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isCallExpression(node) && exactGlobalEvalCall(node)) found = node;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return found!;
}

/** `body` must throw a SyntaxError; the program throws otherwise. */
const expectsSyntaxError = (body: string, prologue = "") => `${prologue}
var caught = false;
try { ${body} } catch (e) { caught = e instanceof SyntaxError; }
if (!caught) throw 1;
`;

describe("#8134 — a rejected literal eval text throws a SyntaxError at its site", () => {
  it.each([
    ["a parse failure in a function", "(function () { eval('var x = ;'); })();"],
    ["an inherited strict early error", "(function () { 'use strict'; eval('var arguments;'); })();"],
    [
      "a strict text's own early error",
      "(function () { eval(\"'use strict'; var f = function () { eval = 42; };\"); })();",
    ],
    ["an expression-position site", "(function () { var r = (eval('a +'), 1); return r; })();"],
    ["an indirect site in global code", "(0, eval)('if (');"],
    ["a folded text", "(function () { eval('var x ' + '= ;'); })();"],
    ["a character no token holds (#8611)", "(function () { eval('var\\u180Efoo;'); })();"],
  ])("%s", async (_, body) => {
    expect(await runs(expectsSyntaxError(body))).toBe("returned");
  });

  it("inherits the strictness of the whole script", async () => {
    expect(await runs(expectsSyntaxError("(function () { eval('arguments = 10'); })();", '"use strict";'))).toBe(
      "returned",
    );
  });

  it.each([
    ["a sloppy caller's valid text", "(function () { eval('arguments = 10'); })();", false],
    ["a strict caller's same text", "(function () { 'use strict'; eval('arguments = 10'); })();", true],
    ["an indirect site in a strict caller", "(function () { 'use strict'; (0, eval)('arguments = 10'); })();", false],
    ["a non-literal text", "(function (s) { eval(s); })('a b');", false],
    ["a text with an HTML-like comment", "eval('a <!-- b');", false],
    // TypeScript reports valid sloppy JavaScript as a parse error; only the codes known to be SyntaxErrors count.
    ["a sloppy legacy octal literal", "(function () { eval('010'); })();", false],
    ["a strict legacy octal literal", "(function () { 'use strict'; eval('010'); })();", true],
    ["a sloppy octal escape", "(function () { eval(\"'\\\\08'\"); })();", false],
    ["a sloppy leading-zero decimal", "(function () { eval('08.5'); })();", false],
    ["a private name after an optional chain", "eval('class C { #f = 3; m() { return this?.#f } }');", false],
    ["a destructuring default holding `in`", "eval(\"for ([a = 'x' in {}] of []) ;\");", false],
    [
      "U+180E in a string, a template, a regular expression and a comment",
      "eval('\"\\u180E\" + `\\u180E` + /\\u180E/ //\\u180E');",
      false,
    ],
    ["an emoji", "eval('x = \\u{1F600};');", true],
    ["an unassigned character", "eval('\\u0378 = 1;');", false],
    ["a zero-width joiner in an identifier", "eval('a\\u200Db = 1;');", false],
    ["`async` compared, not a generic arrow function", "eval('(async<a,b>(/ /))/2');", false],
    ["the same with a character no token holds in the pattern", "eval('(async/**/<a,b>(/\\u20ac/))/2');", false],
    ["a stray `#`", "eval('a # b');", false],
    ["an escaped `let`", "eval('l\\\\u0065t\\na');", false],
    ["a Script's `await` identifier", "eval('async function await() {}\\nawait instanceof Function;');", false],
  ])("%s: rejected %s", (_, source, rejected) => {
    expect(rejectsLiteralEvalText(firstCall(source))).toBe(rejected);
  });

  // Valid texts TypeScript reports as parse errors (review of #8134). No site kind runs them yet, so their function is
  // an abort body that traps; it must not throw a catchable SyntaxError.
  it.each([
    ["sloppy `010`", "(function () { r = eval('010'); })();"],
    [
      "a private name after an optional chain",
      "(function () { r = eval('class C { #f = 3; m() { return this?.#f } }; new C().m()'); })();",
    ],
  ])("a valid text the parser reports is no throwing site: %s", async (_, body) => {
    const result = await compile(
      `var r; try { ${body} } catch (e) { if (e instanceof SyntaxError) throw 1; }`,
      options as never,
    );
    expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
    const init = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
    expect(init).not.toThrow(WebAssembly.Exception);
  });

  it("a site whose eval may not be the realm's refuses the program at select", async () => {
    const errors = await errorsOf(`eval = function () {};\n${expectsSyntaxError("eval('a +');")}`);
    expect(errors).toEqual(["ir/from-ast: eval literal: the global eval is not pristine (#7363 A4) in <module-init>"]);
  });

  it("a shadowed eval is no site", async () => {
    const errors = await errorsOf("(function (eval) { eval('a b'); })(function () {});");
    expect(errors).toEqual([]);
  });
});
