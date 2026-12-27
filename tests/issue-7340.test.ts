// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7340 — `var w = new String("abc")` (and `Number`, `Boolean`) in a script's top-level code. Each row is checked against
// Node. The programs also run without the test262 harness: with it a wrong `.length` was right by accident once.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";

type Result = Awaited<ReturnType<typeof compile>>;

const scriptOptions = {
  fileName: "test.js",
  allowJs: true,
  skipSemanticDiagnostics: true,
  deferTopLevelInit: true,
  target: "standalone",
} as const;

function harnessed(body: string): string {
  const source = `/*---\ndescription: 7340\n---*/\n${body}\n`;
  return assembleOriginalHarness(source, parseMeta(source) as never).primary.source;
}

async function compileScript(source: string): Promise<Result> {
  return compile(source, scriptOptions);
}

async function runsClean(result: Result): Promise<void> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
  (result.importObject as { __setInstance?: (i: WebAssembly.Instance) => void } | undefined)?.__setInstance?.(instance);
  expect(() => (instance.exports.__module_init as () => void)()).not.toThrow();
}

/** node runs the body in a fresh realm: a row that patches a prototype must not leak into the next. */
function nodeRunsClean(body: string): void {
  expect(() => runInNewContext(body, {})).not.toThrow();
}

const ROWS: Record<string, { readonly make: string; readonly checks: string }> = {
  String: {
    make: 'new String("abc")',
    checks: `
      if (typeof w !== "object") throw "typeof";
      if (w !== w) throw "identity";
      if (w === "abc") throw "=== primitive";
      if (w != "abc") throw "!=";
      if (!(w == "abc")) throw "==";
      if (w + "d" !== "abcd") throw "+";
      if (!w) throw "truthy";
      if (w - 1 === w - 1) throw "NaN";`,
  },
  Number: {
    make: "new Number(1)",
    checks: `
      if (typeof w !== "object") throw "typeof";
      if (w === 1) throw "=== primitive";
      if (w != 1) throw "!=";
      if (w + 1 !== 2) throw "+";
      if (w * 3 !== 3 || -w !== -1 || w % 2 !== 1 || (w & 3) !== 1) throw "arith";
      if (!(w < 2) || !(w >= 1)) throw "relational";
      w++;
      if (w !== 2) throw "w++ is the number 2";`,
  },
  "Boolean(false)": {
    make: "new Boolean(false)",
    checks: `
      if (!w) throw "a Boolean(false) object is truthy";
      var r = 0; if (w) r = 1;
      if (r !== 1) throw "if";
      if (typeof w !== "object") throw "typeof";
      if (w != false) throw "!= false";
      if (w + 1 !== 1) throw "+";
      w--;
      if (w !== -1) throw "w--";`,
  },
  // S2: no argument, or an argument the row converts (ToString / ToNumber).
  "String()": {
    make: "new String()",
    checks: `
      if (typeof w !== "object") throw "typeof";
      if (w + "" !== "") throw "+";
      if (!w) throw "an empty String object is truthy";
      if (w != "") throw "!=";`,
  },
  "String(number)": {
    make: "new String(-1.5)",
    checks: `
      if (w + "" !== "-1.5") throw "+";
      if (w != "-1.5") throw "!=";`,
  },
  "String(boolean)": {
    make: "new String(true)",
    checks: `
      if (w + "!" !== "true!") throw "+";`,
  },
  "Number()": {
    make: "new Number()",
    checks: `
      if (w + 1 !== 1) throw "+";
      if (!w) throw "a Number(0) object is truthy";`,
  },
  "Number(string)": {
    make: 'new Number("12")',
    checks: `
      if (w + 1 !== 13) throw "+";
      if (w != 12) throw "!=";`,
  },
  "Number(non-numeric string)": {
    make: 'new Number("x")',
    checks: `
      if (w + 1 === w + 1) throw "NaN";`,
  },
  "Boolean()": {
    make: "new Boolean()",
    checks: `
      if (!w) throw "a Boolean(false) object is truthy";
      if (w != false) throw "!=";`,
  },
};

describe("#7340 — a stored wrapper answers as node", () => {
  for (const [name, { make, checks }] of Object.entries(ROWS)) {
    const body = `var w = ${make};${checks}`;
    it(`node agrees: ${name}`, () => nodeRunsClean(body));

    for (const [shape, source] of [
      ["bare", body],
      ["harnessed", harnessed(body)],
    ] as const) {
      it(`standalone, ${shape}: ${name}`, async () => {
        const result = await compileScript(source);
        await runsClean(result);
      }, 60_000);
    }
  }

  it("standalone: a plain `=` store after `var w;`", async () => {
    const body = `var w; w = new Number(5); if (w - 5 !== 0) throw "x";`;
    nodeRunsClean(body);
    const result = await compileScript(body);
    await runsClean(result);
  }, 60_000);

  it("standalone: a top-level function reads the var through an operator", async () => {
    const body = `var w = new Number(2); function f() { return w * 3; } if (f() !== 6) throw "x";`;
    nodeRunsClean(body);
    const result = await compileScript(body);
    await runsClean(result);
  }, 60_000);
});

describe("#7340 — a wrapper used in other ways", () => {
  const rows: Record<string, string> = {
    "a String wrapper's own `length`": `var s = new String("abc"); if (s.length !== 3) throw "x";`,
    "an inherited method read": `var s = new String("abc"); if (typeof s.valueOf !== "function") throw "x";`,
    "an Object.prototype method read": `var b = new Boolean(true); if (typeof b.hasOwnProperty !== "function") throw "x";`,
    "a missing member read": `var n = new Number(1); if (n.zz !== undefined) throw "x";`,
    "a Number wrapper's relational operand against a string": `var n = new Number(1); if (!(n < "9")) throw "x";`,
    "a String wrapper's relational operand (compared numerically)": `var s = new String("a"); if (!(s < "b")) throw "x";`,
    "a String wrapper's relational operand, inside a function": `var s = new String("10"); function f() { return s < "9"; } if (!f()) throw "x";`,
    "a use before the store": `var r = n + 1; var n = new Number(5); if (r === r) throw "x";`,
    "a function returning a member value": `var s = new String("abc"); function f() { return s.length; } if (f() !== 3) throw "x";`,
    "element read (answers wrong for a String wrapper)": `var w = new String("abc"); if (w[0] !== "a") throw "x";`,
    "void operand (withdrawn: undefined compare on f64)": `var w = new Boolean(true); if (void w !== undefined) throw "x";`,
    "loose == null (withdrawn: bare null)": `var w = new Number(1); if (w == null) throw "x";`,
    "switch discriminant (withdrawn)": `var w = new Number(1); switch (w) { case 1: throw "x"; }`,
    "method call": `var w = new Number(1); if (w.toString() !== "1") throw "x";`,
    "call argument": `function f(x) { return x + ""; } var w = new Number(1); if (f(w) !== "1") throw "x";`,
    alias: `var w = new Number(1); var t = w; if (t - 1 !== 0) throw "x";`,
    "template substitution": 'var w = new Number(1); if (`${w}` !== "1") throw "x";',
    "for-in, in, instanceof, delete": `var w = new String("ab"); var n = 0; for (var k in w) n++;
        if (n !== 2 || !("length" in w) || !(w instanceof String) || !delete w.x) throw "x";`,
    "a user `function String` in the file": `var w = new String("abc"); if (w.v !== "abc") throw "x"; function String(v) { this.v = v; }`,
    "`String` reassigned": `var keep = String; String = keep; var w = new String("abc"); if (w + "" !== "abc") throw "x";`,
    "a parameter named `Number` anywhere in the file": `function g(Number) { return Number; } var w = new Number(1); if (w - 1 !== 0) throw "x";`,
    "`Number.prototype.valueOf` patched": `Number.prototype.valueOf = function () { return 7; }; var w = new Number(1); if (w + 1 !== 8) throw "x";`,
    "eval in the file": `eval("1"); var w = new Number(1); if (w - 1 !== 0) throw "x";`,
    "a family the row does not convert (Number of a boolean)": `var w = new Number(true); if (w + 1 !== 2) throw "x";`,
    "an object argument with its own toString": `var w = new String({ toString: function () { return "q"; } }); if (w + "" !== "q") throw "x";`,
    "a member read of the sum (S2 form)": `var w = new String(); var r = (w + "").length; if (r !== 0) throw "x";`,
    "a member read of the sum (S1 form)": `var w = new String("a"); var r = (w + "").length; if (r !== 1) throw "x";`,
    "a member read of a chained sum": `var w = new String("a"); var r = (w + "b" + "c").length; if (r !== 3) throw "x";`,
    "two arguments": `var w = new Number(1, 2); if (w - 1 !== 0) throw "x";`,
    "`new String(null)`": `var w = new String(null); if (w + "" !== "null") throw "x";`,
    "a function-local var": `function f() { var w = new Number(1); return w - 1; } if (f() !== 0) throw "x";`,
  };

  it("a construction inside an array literal", async () => {
    const body = `var r = [new Number(1)]; if (r[0] - 1 !== 0) throw "x";`;
    nodeRunsClean(body);
    const result = await compileScript(body);
    await runsClean(result);
  }, 60_000);

  it.each(Object.entries(rows))(
    "%s",
    async (_name, body) => {
      nodeRunsClean(body);
      await runsClean(await compileScript(body));
    },
    60_000,
  );
});
