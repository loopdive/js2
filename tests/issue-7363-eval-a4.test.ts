// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7363 A4 (narrowed) — a top-level literal direct eval in statement position is a direct call of its called script's
// init, with no run-time %eval% identity test: the global `eval` is the realm's at every site when no source rebinds
// it (`pristineBuiltinGlobal`) and no sloppy function lets its ambient `this`, the global object, escape
// (`ambientThisMayBeGlobal`). Otherwise the site refuses at select by A4's name. Every row goes through the
// Prepared entry with the census's options (scripts/ir-census/prepared-census.mts).
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { WRITTEN_NAME_PREFIX } from "../src/ir/eval/written-names.js";
import { compile, requiredPreparedEmission, requiredPreparedFailure } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { hasHtmlLikeComment } from "../src/frontend/eval/script.js";

const literalEvalTexts = (file: string, text: string) => literalDynamicCodeTexts(file, text).map((row) => row.text);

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
} as const;

const NOT_PRISTINE = "ir/from-ast: eval literal: the global eval is not pristine (#7363 A4) in <module-init>";
const NOT_IN_SCOPE = `ir/from-ast: identifier "eval" is not in scope in <module-init>`;
const NO_PROVIDER = "ir/from-ast: eval statement has no eval provider in <module-init>";

type Result = Awaited<ReturnType<typeof compile>>;
const compiled = (source: string) => compile(source, options as never);
const gaps = async (source: string) =>
  (await compiled(source)).errors.filter((error) => error.severity === "error").map((error) => error.message);

/** How the program's startup ended. */
function run(result: Result): "returned" | "threw" {
  expect(result.errors.filter((error) => error.severity === "error")).toEqual([]);
  try {
    (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
    return "returned";
  } catch (error) {
    expect(error).toBeInstanceOf(WebAssembly.Exception);
    return "threw";
  }
}

/** How node's run of the source as a sloppy script ended. */
function node(source: string): "returned" | "threw" {
  try {
    runInNewContext(source);
    return "returned";
  } catch {
    return "threw";
  }
}

describe("#7363 A4 — a write of the global eval anywhere refuses the site by name", () => {
  // A top-level `var eval` or `function eval(){}` binds the call's `eval` in the source, so it is no site at all
  // (slice 1's rows).
  it.each([
    ["a member write through globalThis", "globalThis.eval = f;"],
    ["a member write through this", "this.eval = f;"],
    ["delete", "delete eval;"],
  ])("%s", async (_label, write) => {
    expect(await gaps(`var f = 0;\neval("1");\n${write}`)).toEqual([NOT_IN_SCOPE]);
  });

  // (#9226) The site asks for its callee where the program assigns the name.
  it.each([
    ["an assignment", "eval = f;"],
    ["a destructuring target", "[eval] = [f];"],
    ["an assignment in a function beside another's own eval", "function g() { eval = f; }\nfunction h(eval) {}\ng();"],
  ])("runs what the callee is after %s", async (_label, write) => {
    const site = 'if (eval("1") !== 1) throw 1;';
    const source = `var f = function () { return 9; };\n${site}\n${write}\nif (eval("1") !== 9) throw 1;`;
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  it("finds no function after a compound assignment", async () => {
    const source = `if (eval("1") !== 1) throw 1;
eval += "";
if (typeof eval !== "string") throw 2;
try { eval("1"); } catch (error) { if (!(error instanceof TypeError)) throw 3; var caught = true; }
if (!caught) throw 4;`;
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  // (#8806) A function's own `eval` is not the global one, written or not.
  it.each([
    ["nothing binds or writes eval", ""],
    ["a function has a var of that name", "function g() { var eval = 1; eval = 2; }"],
    ["a function has a function of that name", "function g() { function eval() {} }"],
  ])("lowers the site when %s", async (_label, local) => {
    expect(run(await compiled(`var f = 0;\neval("1");\n${local}`))).toBe("returned");
  });

  // RV7502 (second round): a site whose value is used makes no source, so it refuses as on main.
  it("makes no source of a site whose completion value is used", async () => {
    expect(literalEvalTexts("test.js", 'var v = eval("1");')).toEqual([]);
  });
});

describe("#7363 A4 — admission decides a site before lowering (RV7502 2)", () => {
  // `discardsValue`: each form lowers through from-ast's statement position.
  it.each([
    ["an expression statement", 'eval("1");'],
    ["a labelled expression statement", 'L: eval("1");'],
    ["a parenthesized expression statement", '(eval("1"));'],
    ["the operand of void", 'void eval("1");'],
    ["a comma's left operand", 'eval("1"), 0;'],
    ["a parenthesized comma's left operand", '((eval("1")), 0);'],
    ["a discarded comma's right operand", '0, eval("1");'],
    ["a discarded conditional's arm", 'var c = 1;\nc ? eval("1") : 0;'],
    ["a voided conditional's arm", 'var c = 0;\nvoid (c ? 0 : eval("1"));'],
  ])("lowers %s", async (_label, source) => {
    expect(run(await compiled(source))).toBe("returned");
  });

  // A used value makes no source (A5's), so the site refuses as on main; a for incrementor's comma list is lowered
  // clause by clause as values.
  it.each([
    ["a var initializer", 'var v = eval("1");'],
    ["a used comma's right operand", 'var v = (0, eval("1"));'],
    ["an argument", 'function f(a) {}\nf(eval("1"));'],
    ["a condition", 'if (eval("1")) {}'],
    ["a used conditional's arm", 'var c = 1;\nvar v = c ? eval("1") : 0;'],
    ["a discarded conditional's condition", 'eval("1") ? 0 : 1;'],
    ["a clause of a for incrementor", 'for (var i = 0; i < 1; eval("1"), i++) {}'],
  ])("makes no source of %s", async (_label, source) => {
    expect(literalEvalTexts("test.js", source)).toEqual([]);
  });

  // The refusal is at select, and the program falls back to the compile without texts, main's, which refuses too.
  // (#9226) A program with a name of the eval rewrite is not rewritten, so its sites meet the admission.
  it("is a select-time refusal of the program, answered when main's compile refuses too", async () => {
    const result = await compiled(`var f = 0, ${WRITTEN_NAME_PREFIX}f;\neval("1");\neval = f;`);
    expect(requiredPreparedFailure(result)).toMatchObject({
      kind: "unsupported",
      failure: { code: "literal-eval-site-unsupported", stage: "select", detail: NOT_PRISTINE },
    });
  });

  // Annex B.1.1: TypeScript parses `o.p <!--o.p` as `o.p < !(--o.p)`, so such a text makes no source and its site
  // keeps the refusal it has without one.
  it.each([
    ["an HTML open comment", "o.p <!--o.p"],
    ["an HTML close comment after a line terminator", "x = 1\n--> comment"],
    ["an HTML close comment at the start", "-->x"],
  ])("makes no source of %s", async (_label, text) => {
    const source = `var o = { p: 1 }, x;\neval(${JSON.stringify(text)});`;
    expect(literalEvalTexts("test.js", source)).toEqual([]);
    expect(await gaps(source)).toEqual([NO_PROVIDER]);
  });

  // `1 < !--y` holds none; its store into `y` already makes no source, so the member form is the one that does.
  it("holds no HTML comment in `1 < !--y`, and `1 < !--o.p` makes a source", () => {
    expect(hasHtmlLikeComment("1 < !--y")).toBe(false);
    expect(literalEvalTexts("test.js", 'var o = { p: 1 };\neval("1 < !--o.p");')).toEqual(["1 < !--o.p"]);
  });

  it.each(["<!--", "a\r-->", "a\u2028 /* c */ -->", "/*\n*/ -->"])("hasHtmlLikeComment(%j)", (text) => {
    expect(hasHtmlLikeComment(text)).toBe(true);
  });

  // RV7502 (second round): a site in dead code refuses nothing that main compiles.
  it.each([
    ["a used value", 'var v;\ndo { break; v = eval("1"); } while (false);'],
    [
      "a global eval that is not pristine",
      'function f() { return this; }\nvar h = f;\ndo { break; eval("1"); } while (false);',
    ],
  ])("compiles a dead site with %s, as main does", async (_label, source) => {
    expect(run(await compiled(source))).toBe("returned");
  });
});

describe("#7363 A4 — a sloppy function whose this escapes", () => {
  // PRV-A4 B1: `h()` yields the global object, which writes `eval` unseen. (#9071) The site asks for it where it runs.
  it("the bare return this", async () => {
    const source =
      'function f(){return this} var h = f; var G = h(); G.eval = function(){ return 5; }; if (eval("1") !== 5) throw 1;';
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  it.each([
    ["an alias member", "return this.globalThis;"],
    ["a computed member", 'return this["eval"];'],
    ["a copy", "var t = this;"],
    ["a method call", "return this.valueOf();"],
    ["a constructor member", "return new this.C();"],
    ["a call member's .call", "return this.m.call(null);"],
    ["a tagged template member", "return this.t`x`;"],
    ["a direct eval", 'eval("1");'],
  ])("%s", async (_label, body) => {
    // (#7980) `var h = f` runs first: a site that is the program's first evaluation reads the realm's own eval.
    expect(await gaps(`var h = f;\neval("1");\nfunction f() { ${body} }`)).toEqual([]);
  });

  // RV7502 4: no function is a value here, yet a sloppy plain call still gives `f` the global object as `this`.
  it.each([
    ["through a binding", 'function f(){ return this } var G = f(); G.eval = 1; eval("1");'],
    ["directly", 'function f(){ return this } f().eval = 1; eval("1");'],
  ])("a plain call %s", async (_label, source) => {
    expect(node(source)).toBe("threw");
    expect(run(await compiled(source))).toBe("threw");
  });

  it("a parameter initializer", async () => {
    expect(await gaps('var h = function (a = this) { return 1; };\nh.x = 1;\neval("1");')).toEqual([]);
  });

  it.each([
    ["a member read", "return this.x;"],
    ["a member write", "this.x = 1;"],
    ["instanceof", "return this instanceof f;"],
    ["strict code", '"use strict"; return this;'],
  ])("lowers beside %s", async (_label, body) => {
    expect(run(await compiled(`eval("1");\nfunction f() { ${body} }\nvar h = f;`))).toBe("returned");
  });

  it("lowers beside the harness's Test262Error shape", async () => {
    const source = [
      "function E(m) { if (!(this instanceof E)) return new E(m); this.message = m; }",
      "E.prototype.toString = function () { return this.message; };",
      'eval("1");',
    ].join("\n");
    expect(run(await compiled(source))).toBe("returned");
  });
});

describe("#7363 A4 — the proof's boundary (#7503)", () => {
  // (#7608) `globalThis` is a value, so the name alone refuses nothing: a static member read cannot replace eval.
  // What keeps the proof is the escape check, pinned by the rows below.
  it("a member read through globalThis leaves the site admitted", async () => {
    expect(await gaps('eval("1");\nglobalThis.x;')).toEqual([]);
  });

  it("keeps a harmless global receiver identity comparison beside a discarded eval", async () => {
    const source = 'var g = this; eval("1"); if (g !== this) throw 1;';
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  it.each([
    ["globalThis", 'g["ev" + "al"] = replacement'],
    ["globalThis", 'Object.defineProperty(g, "eval", { value: replacement })'],
    ["this", "Object.assign(g, { eval: replacement })"],
  ])("a discarded literal after %s escapes and %s replaces eval", async (receiver, write) => {
    const source = `var g = ${receiver}; var hit = 0; function replacement() { hit = 9; } ${write}; eval("1"); if (hit !== 9) throw 1;`;
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  // An escaped global object lets user code replace eval before the site runs. (#9071) The site calls what it holds then.
  const VALUE_SITE = 'if (eval("1") !== 9) throw 1;';
  const STATEMENT_SITE = 'var r = 0; eval("r = 1"); if (r !== 0) throw 1;';
  it.each([
    ["a computed key through this", 'var g = this; g["ev" + "al"] = replacement', VALUE_SITE],
    [
      "a property definition through this",
      'var g = this; Object.defineProperty(g, "eval", { value: replacement })',
      VALUE_SITE,
    ],
    ["an assignment through a globalThis alias", "var g = globalThis; g.eval = replacement", VALUE_SITE],
    ["a computed key through a globalThis alias", 'var g = globalThis; g["ev" + "al"] = replacement', VALUE_SITE],
    ["globalThis passed through a call", "function id(v) { return v; } id(globalThis).eval = replacement", VALUE_SITE],
    ["a globalThis alias before a statement site", "var g = globalThis; g.eval = replacement", STATEMENT_SITE],
  ])("a literal site where %s replaces eval", async (_name, write, site) => {
    const source = `function replacement() { return 9; } ${write}; ${site}`;
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  // #8896 gap: a property stored through an alias of `this` is no global name (`var g = this; g.q = 7; q`), as on main.
  it.fails.each(['if (eval("1") !== 9) throw 1;', 'eval("1"); if (hit !== 9) throw 1;'])(
    "an assignment through this replaces eval for %s",
    async (site) => {
      const source = `var g = this; var hit = 0; function replacement() { return (hit = 9); } g.eval = replacement; ${site}`;
      expect(node(source)).toBe("returned");
      expect(run(await compiled(source))).toBe("returned");
    },
  );

  it("refuses a literal site when a member write on globalThis names eval", async () => {
    const source = `function replacement() { return 9; } globalThis.eval = replacement; ${VALUE_SITE}`;
    expect(await gaps(source)).toEqual([NOT_IN_SCOPE]);
  });
});

describe("#7363 A4 — a text beside a dynamic import that never runs lowers into its caller (#8958)", () => {
  it.each([
    ["a text that reads a var", `var x = 1;\ndo { break; eval("import('a' + x)"); } while (false);`],
    [
      "a text that reads an outer lexical binding",
      `let y = 1;\ndo { break; eval("import('a' + y)"); } while (false);\nif (y !== 1) throw 1;`,
    ],
  ])("%s", async (_label, source) => {
    const result = await compiled(source);
    expect(requiredPreparedEmission(result)!.units.sources.map((row) => row.file)).toEqual(["test.js"]);
    expect(run(result)).toBe("returned");
  });
});

describe("#7363 A4 — a site runs its text", () => {
  // The text reads the entry's var and writes a property of its object; a wrong value throws, in either engine.
  const A3 =
    'var x = 1;\neval("if (x !== 1) throw 2;");\nvar o = { v: 0 };\neval("o.v = x + 1;");\nif (o.v !== 2) throw 3;';

  it.each([
    ["the A3 program", A3],
    ["the A3 program, ending in a text that throws", `${A3}\neval("if (o.v === 2) throw 4;");`],
  ])("agrees with node on %s", async (_label, source) => {
    expect(run(await compiled(source))).toBe(node(source));
  });

  it.each([
    [1, "returned"],
    [2, "threw"],
  ] as const)("reads the outer lexical binding when comparing against %i", async (expected, verdict) => {
    const source = `let y = 1; eval("if (y !== ${expected}) throw 1;");`;
    const result = await compiled(source);
    expect(requiredPreparedEmission(result)!.units.sources.map((row) => row.file)).toEqual(["test.js"]);
    expect(node(source)).toBe(verdict);
    expect(run(result)).toBe(verdict);
  });

  it("runs a discarded direct eval with the strictness of its Script", async () => {
    const body = `var o = {}; Object.defineProperty(o, "x", {value: 0}); eval("o.x = 1");`;
    const strict = `"use strict"; ${body}`;
    expect(literalDynamicCodeTexts("test.js", strict)).toEqual([]);
    expect(literalDynamicCodeTexts("test.js", strict, true).map(({ kind }) => kind)).toEqual(["eval"]);
    expect(node(body)).toBe("returned");
    expect(run(await compiled(body))).toBe("returned");
    expect(node(strict)).toBe("threw");
    expect(run(await compiled(strict))).toBe("threw");
  });

  it("is the text that throws", () => {
    expect(node(`${A3}\neval("if (o.v === 2) throw 4;");`)).toBe("threw");
  });

  it("runs its text each time a loop reaches it", async () => {
    const source = 'var o = { c: 0 };\nfor (var i = 0; i < 3; i++) eval("o.c = o.c + 1;");\nif (o.c !== 3) throw o.c;';
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });

  it("preserves strict early errors in value-producing eval", async () => {
    const source = `"use strict"; if (eval("010") === 8) throw 1;`;
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  });

  it.each([
    ["two expressions", 'if (eval("1; 2") !== 2) throw 1;'],
    ["live global value", 'var n = 3; if (eval("n + 4") !== 7) throw 1;'],
    ["strict caller", '"use strict"; if (eval("1 << 2") !== 4) throw 1;'],
    [
      "repeated side effects",
      'var o = { n: 0 }; for (var i = 0; i < 2; i++) if (eval("o.n++; o.n") !== i + 1) throw 1;',
    ],
    ["consumed only at the site", 'var o = { n: 0 }; if (false && eval("o.n++")) throw 1; if (o.n) throw 1;'],
    ["string directive as a value", `if (eval('"use strict"') !== "use strict") throw 1;`],
  ])("returns the Script completion for %s", async (_name, source) => {
    expect(node(source)).toBe("returned");
    expect(run(await compiled(source))).toBe("returned");
  });
});
