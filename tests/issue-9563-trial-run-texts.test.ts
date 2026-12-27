// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9563) The texts that a trial run of the program sees reach `eval` and `Function` (`src/ir/eval/trial/`), and how
// they run in place of the call: on the strict Prepared entry against Node.
import { describe, expect, it } from "vitest";
import { reachedTexts } from "../src/ir/eval/reached-texts.js";
import { tryOut } from "../src/ir/eval/trial/trial-run.js";
import { ts } from "../src/ts-api.js";
import { preparedLines, prints, printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

/** The texts at the calls of `eval` and `Function` in `source`, in source order. */
function found(source: string): (readonly string[])[] {
  const file = ts.createSourceFile("test.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const sites: (readonly string[])[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^(?:eval|Function)$/.test(node.expression.getText()))
      sites.push(reachedTexts(node).texts.map((texts) => texts.join("|")));
    ts.forEachChild(node, visit);
  };
  visit(file);
  return sites;
}

/** Makes an object whose iterator does some work for each value, and is done where `isDone` says so. */
const ITERATOR = `var count = 0; function of(isDone) { return { [Symbol.iterator]: function () { return { next: function () {
  for (var i = 0, sum = 0; i < 300; i++) sum += i; count++; return { done: isDone(), value: sum }; } }; } }; }`;

describe("#9563 the trial run finds the texts", () => {
  it.each([
    ["of a parameter", `function run(code) { return eval(code); } run("1"); run("2" + "3");`, [["1", "23"]]],
    [
      "of a loop",
      `for (var op of ["+", "-"]) for (let i = 0; i < 2; i++) eval("1" + op + i);`,
      [["1+0", "1+1", "1-0", "1-1"]],
    ],
    [
      "that a function makes, whose own functions are called later",
      `function raises(prefix) { return function (code) { eval(prefix + code); }; } raises("a;")("b");`,
      [["a;b"]],
    ],
    [
      "of several arguments",
      `["a", "b"].forEach(function (p) { Function(p, "return " + p); });`,
      [["a|return a", "b|return b"]],
    ],
    [
      "of branches that nothing decides",
      `function run(s) { eval(s); } if (Math.random() > 0.5) run("1"); else run("2");`,
      [["1", "2"]],
    ],
    ["none that input makes", `eval(String(Date.now()));`, [[]]],
    ["after a loop without an end", `while (true) {} eval("1" + 1);`, [["11"]]],
    ["after a built-in that a Symbol is given to", `"".repeat(Symbol("")); eval("1" + 1);`, [["11"]]],
    ["of a RegExp's source", `eval("/" + /a[/]b/u.source + "/u"); eval(/c/g + ".x");`, [["/a[/]b/u"], ["/c/g.x"]]],
    [
      "after a loop that leaves an endless iterator",
      `${ITERATOR} for (var x of of(() => false)) break; eval("1" + 1);`,
      [["11"]],
    ],
    ["while an iterator goes on", `${ITERATOR} for (var x of of(() => count > 1)) eval("a" + count);`, [["a1"]]],
    [
      "behind what a RegExp has",
      `var r = /a/g; r.test("a"); if (r.lastIndex > 0 && "sticky" in r) eval("1" + 1);`,
      [["11"]],
    ],
    [
      "of a member that is named like a symbol",
      `var o = { "Symbol.iterator": "1" }; for (var k in o) eval(o[k] + 1);`,
      [["11"]],
    ],
    [
      "behind a symbol of a class",
      `class C { [Symbol.iterator]() {} } if (new C()[Symbol.iterator]) eval("1" + 1);`,
      [["11"]],
    ],
    [
      "after loops whose lists grow",
      `for (var i = 0; i < 30; i++) { var a = ["1"]; for (var x of a) { eval(x); if (x.length > Date.now()) a.push(x + 1); } } eval("1" + 1);`,
      [["1"], ["11"]],
    ],
    [
      "behind an iterator that does not say its end",
      `${ITERATOR} if (Array.from(of(() => Date.now() > 1)).length === 3) eval([...of(() => Date.now() > 1), "1+1"].join(""));`,
      [["1+1"]],
    ],
    [
      "behind a key that code of the program makes",
      `var n = 0, k = { toString() { n++; return "a"; } }, o = { a: 1 }; o[k] += 1; eval("1+" + n);`,
      [["1+1"]],
    ],
    ["after a loop that declares nothing", `for (let in { a: 1 }) {} eval("1" + 1);`, [["11"]]],
  ])("%s", (_title, source, texts) => {
    expect(found(source)).toEqual(texts);
  });
});

it.each([
  [
    "a list that doubles",
    `var end = Date.now(), a = [1]; while (true) { if (a.length > end) break; a = a.concat(a); }`,
  ],
  ["a long list that is copied", `for (let i = 0; i < 2000; i++) for (let j = 0; j < 100; j++) Array(50000).slice();`],
  ["a number that is squared", `var x = 3n; for (let i = 0; i < 100; i++) x = x * x;`],
  ["a list of no length", `try { Array.from({ length: -1 }); } catch (e) {}`],
])("#9563 the trial run ends soon after %s", (_title, source) => {
  const start = performance.now();
  found(`${source} eval("1");`);
  expect(performance.now() - start).toBeLessThan(10_000);
});

it("#9563 the trial run stops where a built-in calls back without end", () => {
  const source = `var a = Array(50000); for (;;) a.forEach(function () {}); eval(a);`;
  const file = ts.createSourceFile("t.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const start = performance.now();
  tryOut(file, () => {});
  expect(performance.now() - start).toBeLessThan(5_000);
});

describe("#9563 a name that a text declares means what it did", () => {
  agree({
    "for each of two texts that declare it late": `
      function f(s) { var r; try { w; r = "no"; } catch (e) { r = e.name; } eval(s); return r + w; }
      print(f("var w = 1")); print(f("var w = 2"));`,
    "before an eval that the trial run does not reach has read it": `
      var y = "global", o = {}; Object.defineProperty(o, "flag", { value: true });
      function f() { let s = "y"; var r; if (o.flag) r = eval(s); eval("var y = 'own'"); return r + "/" + y; }
      print(f());`,
    "where only the constants of a text are known": `
      var y = "global", line = Date.now() < 0 ? " " : "\\n";
      function a(x) { var r = eval("//" + x + " y"); eval("var y = 'own'"); return r + "/" + y; }
      a(" "); print(a(line));`,
    "where a global of the name is made before": `
      function f() { (0, eval)("q = 'g'"); var r = q; eval("var q = 1"); return r + "/" + q; }
      print(f());`,
  });
});

/** V8 takes `eval(...list)` for an indirect eval; §13.3.6.1 knows no such exception. */
it("#9812 the first of the values that an iterator hands out runs as a direct eval", () =>
  prints(
    `var texts = ["x = 1", "x = 2"], count = 0, x = "global";
    var object = { [Symbol.iterator]: function () {
      return { next: function () { return { done: count++ >= texts.length, value: texts[count - 1] }; } };
    } };
    (function () { var x = "local"; eval(...object); print(x); })();
    print(x + count);`,
    ["1", "global3"],
  ));

describe("#9563 the texts run", () => {
  agree({
    "with the source and the flags of a RegExp": `
      var r = /a[/]b\\/c/gi, same = eval("/" + r.source + "/" + r.flags);
      print([same.source === r.source, eval(String(r)).flags, eval(r.toString()).test("A/B/C")].join());
      print(eval("'" + typeof r + "'"));`,
    "of an object that is walked": `
      var a0 = "zero", a1 = "one", o = { k: "1", [Symbol.iterator]() {
        var n = 0; return { next() { return { done: n >= 2, value: "a" + n++ }; } };
      } };
      for (var text of o) print(eval(text));
      for (var key in o) print(eval("o." + key + "+1"));`,
    "through parameters and loops": `
      function test(code) { try { return eval(code); } catch (e) { return e.name; } }
      var out = [];
      for (var op of ["+", "*", "-", "~~", "@"]) out.push(test("6 " + op + " 3"));
      print(out.join());`,
    "in strict and in sloppy code": `
      function throws(code) { try { Function(code); return "ok"; } catch (e) { return e.name; } }
      function both(code) { return throws(code) + "," + throws("'use strict'; " + code); }
      print([both("arguments = 1"), both("eval = 1"), both("(eval) = 1"), both("010"), both("'\\\\01'")].join(";"));`,
    "with legacy octal numbers": `
      print([eval("010"), eval("08"), Function("return '\\\\101'")(), Function("return 010").toString().length, eval("(function f() { return 010; })").toString(), eval("eval('010')")].join());`,
    "with the variables of a pattern": `
      function f(list) { eval("var [a = 1, ...rest] = " + list + "; var { b = a, c: [d] } = { c: 'xy' }"); return [a, rest.length, b, d].join(); }
      print(f("[]")); print(f("[5, 6, 7]"));
      eval("var [g, h = g] = [3]"); print([g, h, this.g].join());`,
    "with a for-in loop that has a start value": `
      function f() { eval("for (var k = 'none' in {}) {}"); return k; }
      print([f(), eval("for (var m = 1 in { p: 1 }) {} m")].join());`,
    "with two evals that declare the same variable": `
      function f(expr) { eval("var a = " + expr); eval("var a = [a, " + expr + "].length + a"); return 1; }
      print([f("1"), f("2")].join());`,
    "with an eval in a function of the text": `
      var x = 1;
      function f(prefix) { return eval(prefix + "var x = 4; (function get() { return eval('x + 1'); })"); }
      print([f("")(), f("'use strict'; ")(), String(f(""))].join());`,
    "that delete a global variable of their own": `
      function run(code) { return (0, eval)(code); }
      print([run("var made = 5; delete made"), typeof made, run("var x = 1; x")].join());`,
    "with await and yield as names": `
      function run(code) { return eval(code); }
      print([run("var await = 3; await + 1"), run("(function (yield) { return yield; })(7)")].join());`,
    "after a built-in that throws, a labelled loop and a list inside itself": `
      function run(code) { return eval(code); }
      try { [1].slice(1n); } catch (e) { print(e.name); }
      outer: for (var i = 0; i < 3; i++) { for (;;) { print(eval("1+" + i)); continue outer; } }
      var list = [1]; list.push(list); print(String(list)); print(run("1+1"));`,
    "with functions that answer the text they had": `
      print(eval("(class C { m = function () { return eval('1'); }; })").toString());
      print(eval("(function(){return 010})")()); print(eval("(function(){return 010})").toString());`,
    "with a class in a regular expression": `
      function test(body) { return eval("/" + body + "/").source; }
      print([test("[/]"), test("a[\\\\]/]b")].join());`,
  });

  it("aborts on a text that the trial run does not see", async () => {
    const run = preparedLines(
      `function run(code) { return eval(code); } print(run("1")); print(run(["2"].sort()[0]));`,
    );
    await expect(run).rejects.toThrow();
  });
});
