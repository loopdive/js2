// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8141 — a literal `Function(p1, …, body)` site on the Prepared path: its pieces are the ToString of literal
// primitives (`null`, numbers, `void 0`, `undefined`), its body may bind and store in its own scopes, its HTML-like
// comments are parsed as CreateDynamicFunction parses them, and a text CreateDynamicFunction certainly rejects throws
// a SyntaxError at the site. Every row goes through the Prepared entry with the census's options.
import { describe, expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { rejectsLiteralFunctionText } from "../src/ir/eval/function-site-texts.js";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";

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

/** The kinds of the qualifying sites of `source`. */
const siteKinds = (source: string) => literalDynamicCodeTexts("test.js", source, true).map((row) => row.kind);

/** The first call or `new` of `source`. */
function firstSite(source: string): ts.CallExpression | ts.NewExpression {
  let found: ts.CallExpression | ts.NewExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && (ts.isCallExpression(node) || ts.isNewExpression(node))) found = node;
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
  return found!;
}

const expectsSyntaxError = (body: string) => `
var caught = false;
try { ${body} } catch (e) { caught = e instanceof SyntaxError; }
if (!caught) throw 1;
`;

describe("#8141 — a rejected literal Function text throws a SyntaxError at its site", () => {
  it.each([
    ["a duplicate parameter of a strict body", `Function('a', 'a', '"use strict";');`],
    ["a strict parameter named eval", `new Function('eval', '"use strict";');`],
    ["a strict body with a with statement", `Function("'use strict'; var o = {}; with (o) {}");`],
    ["a close comment that starts no line of the parameters", `Function("-->", "");`],
    ["a site in a function", `(function () { Function("return 1 +"); })();`],
  ])("%s", async (_, body) => {
    expect(await runs(expectsSyntaxError(body))).toBe("returned");
  });

  it.each([
    [`Function("a", "return a")`, false],
    [`Function("a,a", "return a")`, false],
    [`Function("a", "return a +")`, true],
    [`Function(x, "return a +")`, false],
    [`Function("'<!--'", "")`, false],
  ])("%s certainly throws: %s", (source, rejected) => {
    expect(rejectsLiteralFunctionText(firstSite(source))).toBe(rejected);
  });
});

describe("#8141 — a literal Function site with primitive pieces and local bindings", () => {
  it("converts primitive pieces with ToString", async () => {
    const source = `
var f = new Function("arg1,arg2,arg3", null);
if (f.length !== 3 || f() !== undefined) throw 1;
var g = Function(1);
if (g() !== undefined) throw 2;
var h = new Function(void 0, "return 'A';");
if (h() !== "A") throw 3;
`;
    expect(await runs(source)).toBe("returned");
  });

  it("binds and stores in its own scopes", async () => {
    const source = `
var f = new Function("a", "var x = a; x = x + 1; var o = {}; o.k = x; return o.k;");
if (f(1) !== 2) throw 1;
`;
    expect(await runs(source)).toBe("returned");
  });

  it.each([
    [`Function("var x = 1; return x;")`, ["function"]],
    [`Function("a", "a = 2; return a;")`, ["function"]],
    [`Function("y = 1;")`, ["function"]],
    [`Function("var eval;")`, []],
    [`Function(x)`, []],
  ])("%s qualifies as %j", (source, kinds) => {
    expect(siteKinds(source)).toEqual(kinds);
  });
});

describe("#8141 — HTML-like comments in literal Function pieces", () => {
  it.each([
    ["a close comment that starts the body", `Function("\\n-->"); Function("-->");`],
    ["a close comment on a later line of the parameters", `Function("\\n-->", "");`],
    ["an open comment", `Function("<!--"); Function("<!--", "");`],
  ])("%s is a comment", async (_, body) => {
    expect(await runs(body)).toBe("returned");
  });

  it("refuses a piece whose comment may lie in a string", () => {
    expect(siteKinds(`Function("'<!--'")`)).toEqual([]);
  });
});
