// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9698: a computed key reaches `constructor` and `__proto__` only where that text can have come from. Everywhere else a
 * table such as `keywords[word]` answers what the program put into it.
 */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { ts } from "../src/ts-api.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

/** The types of the argument of `seen(…)`. */
function seen(source: string): string {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": source }, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  let found = "";
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === "seen") {
      const { types, open } = known.expression(node.arguments[0]!);
      const names = [...types].map((type) => (typeof type === "string" ? type : type.code ? "function" : "object"));
      found = [...new Set(names), ...(open ? ["?"] : [])].sort().join(" ");
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  return found;
}

/** A table of numbers, asked for the word that `word` gives; the program also contains `beside`. */
const table = (word: string, beside = ""): string => `(function () {
  function seen() {}
  var list = ["if", "in"], table = {};
  for (var i = 0; i < list.length; i++) table[list[i]] = i;
  ${beside}
  seen(table[${word}]);
})();`;

const CONSTRUCTOR = `var other = {}; other["constructor"] = 1; seen.call(null, "constructor");`;

describe("#9698 the texts that name what every object inherits", () => {
  it.each([
    ["a text of the program", `list[0]`, CONSTRUCTOR],
    ["a cut-out text", `"in or if".slice(3)`, CONSTRUCTOR],
    ["a text put together", `"i" + "f"`, CONSTRUCTOR],
    ["the names of another object", `Object.keys({ a: 1 })[0]`, CONSTRUCTOR],
    ["a loop over the names of another object", `k`, `for (var k in { a: 1 }); ${CONSTRUCTOR}`],
    ["a list that never holds one", `list[i - 1]`, `var more = ["constructor"]; ${CONSTRUCTOR}`],
  ])("do not come from %s", (_, word, beside) => {
    expect(seen(table(word, beside))).toBe("int32 number undefined");
  });

  it.each([
    ["itself", `"constructor"`, ""],
    ["a variable", `name`, `var name = i ? "constructor" : "if";`],
    ["a list", `list[1]`, `list.push("constructor");`],
    ["a call", `id(1)`, `function id() { return ["constructor"][0]; }`],
    ["a sum with nothing", `a + ""`, `var a = ["constructor"][0];`],
    ["a template", "`${a}`", `var a = ["constructor"][0];`],
    ["a part of a text", `a.slice(0)`, `var a = "constructor" + i;`],
    ["parts that are joined", `["", a].join("")`, `var a = "constructor";`],
    ["a replacement", `"x".replace("x", a)`, `var a = "constructor";`],
    ["a conversion", `String(o)`, `var o = { toString: function () { return "constructor"; } };`],
    ["an object as the key", `o`, `var o = { toString: function () { return "constructor"; } };`],
    ["an object in a sum", `o + ""`, `var o = { valueOf: function () { return "constructor"; } };`],
    ["a list of names", `Object.keys(o)[0]`, `var o = { constructor: 1 };`],
    ["a list of all names", `n[i]`, `function F() {} var n = Object.getOwnPropertyNames(F.prototype);`],
    ["a loop over names", `k`, `var o = { constructor: 1 }; for (var k in o);`],
    ["a loop over inherited names", `k`, `var o = Object.create({ constructor: 1 }); for (var k in o);`],
    ["JSON", `JSON.parse('["constructor"]')[0]`, ""],
    ["a split text", `a.split(",")[1]`, `var a = "constructor";`],
    ["another case", `a.toLowerCase()`, `var a = "constructor";`],
  ])("come from %s", (_, word, beside) => {
    expect(seen(table(word, beside))).toMatch(/function|\?/);
  });
});

/** Each calls `ran` through the constructor that a computed name finds. */
const FOUND: readonly string[] = [
  `var k="con"+"structor";({})[k].defineProperty=ran;Object.defineProperty({},"a",{})`,
  `var k=["con","structor"].join("");({})[k].keys=ran;Object.keys({})`,
  `var a="con";({})[\`\${a}structor\`].keys=ran;Object.keys({})`,
  `function F(){}F.prototype.run=ran;var k="a constructor".slice(2);new (new F())[k]().run()`,
  `function F(){}var o=new F();F.prototype.run=ran;var k="__proto__";o[k].run()`,
  `var o={};o["__pro"+"to__"]={run:ran};o.run()`,
  `function F(){ran()}var t={},k="xconstructor".substring(1);t[k]=F;new t.constructor()`,
  `class A{static s(){ran()}}var a=new A(),n=[3,"constructor"];a[n[1]].s()`,
  `class A{static s(){ran()}}var a=new A(),n={x:"constructor"};for(var k in n)a[n[k]].s()`,
  `class A{static s(){ran()}}var a=new A(),n=new Map([["x","constructor"]]);a[n.get("x")].s()`,
  `class A{static s(){ran()}}var a=new A(),o={toString(){return "constructor"}};a[o].s()`,
  `class A{static s(){ran()}}var a=new A(),o={valueOf(){return "constructor"}};a[o+""].s()`,
  `class A{static s(){ran()}}var a=new A(),o={toString(){return "structor"}};a["con"+o].s()`,
  `class A{static s(){ran()}}var a=new A();a[JSON.parse('{"k":"constructor"}').k].s()`,
  `class A{static s(){ran()}}var a=new A();a[Object.getOwnPropertyNames(A.prototype)[0]].s()`,
  `class A{static s(){ran()}}var a=new A();a["CONSTRUCTOR".toLowerCase()].s()`,
  `class A{static s(){ran()}}var a=new A();a["constructor,x".split(",")[0]].s()`,
  `class A{static s(){ran()}}var a=new A();a["constructor".concat("")].s()`,
  `class A{static s(){ran()}}var a=new A();a[decodeURIComponent("const%72uctor")].s()`,
  `class A{static s(){ran()}}var a=new A();"con-structor".replace(/(.*)-(.*)/,function(m,x,y){a[x+y].s()})`,
  `class A{static s(){ran()}}var a=new A();a[(function(){return arguments[0]})("constructor")].s()`,
  `class A{static s(){ran()}}var a=new A(),{x="constructor"}={};a[x].s()`,
  `class A{static s(){ran()}}var a=new A(),x="con";x+="structor";a[x].s()`,
  `class A{static s(){ran()}}var a=new A(),x=String.raw\`constructor\`;a[x].s()`,
  `class A{static s(){ran()}}var a=new A(),f={constructor(){}};a[f.constructor.name].s()`,
  `class A{static s(){ran()}}var a=new A(),e=new Error("constructor");a[e.message].s()`,
  `class A{static s(){ran()}}var a=new A(),y=Symbol("constructor");a[y.description].s()`,
  `class A{static s(){ran()}}var a=new A();try{throw "constructor"}catch(e){a[e].s()}`,
];

describe("#9698 what a computed name of the constructor runs", () => {
  it.each(FOUND)("is known: %s", async (statements) => {
    const { wrong, calls } = await comparedWithNode(statements);
    expect({ wrong, ran: calls > 0 }).toEqual({ wrong: [], ran: true });
  });
});

/** Words counted in a plain object, where the program has the text elsewhere. */
const WORDS = `${REPORT}
function P(text) { this.text = text; this.at = 0; this.kind = undefined; }
P.prototype.next = function () {
  while (this.text[this.at] === " ") this.at++;
  var start = this.at;
  while (this.at < this.text.length && this.text[this.at] !== " ") this.at++;
  var word = this.text.slice(start, this.at);
  this.kind = kinds.hasOwnProperty(word) ? kinds[word] : names;
  return word;
};
function Kind(label) { this.label = label; }
var names = new Kind("name"), kinds = {};
["if", "in", "do"].forEach(function (each) { kinds[each] = new Kind(each); });`;

describe("#9698 programs that name the constructor", () => {
  it.each([
    [
      "in a text that they read",
      `function test() { var p = new P("if constructor in __proto__ x"), out = []; for (var w = p.next(); w; w = p.next()) out.push(w, p.kind.label); return out.join(); }`,
    ],
    [
      "as a key that they build",
      `function test() { var p = new P("do"), k = "con" + "structor"; p.next(); return p.kind[k] === Kind ? new p[k]("in it").next() : "no"; }`,
    ],
  ])("%s answer as in the JS engine", async (_, body) => {
    const source = `${WORDS}\n${body}`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
