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
    expect(seen(table(word, beside))).toBe("int32 undefined whole");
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
    ["a list of names", `Object.keys(o)[0]`, `var o = { constructor: 1 }; ${CONSTRUCTOR}`],
    ["a list of all names", `n[i]`, `function F() {} var n = Object.getOwnPropertyNames(F.prototype); ${CONSTRUCTOR}`],
    ["a loop over names", `k`, `var o = { constructor: 1 }; for (var k in o); ${CONSTRUCTOR}`],
    ["a loop over inherited names", `k`, `var o = Object.create({ constructor: 1 }); for (var k in o); ${CONSTRUCTOR}`],
    ["JSON", `JSON.parse('["constructor"]')[0]`, ""],
    ["a split text", `a.split(",")[1]`, `var a = "constructor";`],
    ["another case", `a.toLowerCase()`, `var a = "constructor";`],
  ])("come from %s", (_, word, beside) => {
    expect(seen(table(word, beside))).toMatch(/function|\?/);
  });
});

/** `«key»`: a function that only runs where the key is known to name the constructor of an object, `Object`. */
const naming = (statements: string): string =>
  statements.replace(/«(.+?)»/g, "(({})[$1].zz=function(){ran()},Object.zz())");

/** The program has the whole text. */
const ELSEWHERE = `var other=["constructor"];`;

const FOUND: readonly string[] = [
  `var k="__proto__";({})[k].zz=function(){ran()};({}).zz()`,
  `«JSON.parse('{"k":"constructor"}').k»`,
  `function A(){}«Object.getOwnPropertyNames(A.prototype)[0]»`,
  `try{throw "constructor"}catch(e){«e»}`,
  `var r=/constructor/;«r.source»`,
  `var f=function constructor(){};«f.name»`,
  `var o={constructor:function(){}};«o.constructor.name»`,
  `var {x="constructor"}={};«x»`,
  `«(function(){return arguments[0]})("constructor")»`,
  `var x="constructor";var e=Object.entries({[x]:1});«e[0][0]»`,
  `var o={},k="constructor";o[k]=1;for(var p in o)«p»`,
  `var o={},k="constructor";o[k]=1;«Object.keys(o)[0]»`,
  `var o={},k="constructor";o[k]=1;«Object.entries(o)[0][0]»`,
  `var o={},k="constructor";o[k]=1;«Reflect.ownKeys(o)[0]»`,
  `var o=Object.fromEntries([["constructor",1]]);for(var p in o)«p»`,
  `var o=JSON.parse('{"constructor":1}');for(var p in o)«p»`,
  `var o=Object.assign({},{constructor:1});for(var p in o)«p»`,
  `var o={...{constructor:1}};for(var p in o)«p»`,
  `var s=JSON.stringify({a:"constructor"});«s.slice(6,-2)»`,
  `var s=JSON.stringify({a:"constructor"});«JSON.parse(s).a»`,
  `var k=[["constructor"]]+"";«k»`,
  `«[["constructor"]]»`,
  `var r=new RegExp("constructor");«r.source»`,
  `var m=/con(.*)/.exec("constructor");«m[0]»`,
  `var m=/con(.*)/.exec("constructor");«m.input»`,
  `var m=/(?<g>.*)/.exec("constructor");«m.groups.g»`,
  `"constructor".replace(/.+/,function(m){«m»})`,
  `class K{get [Symbol.toStringTag](){return "constructor"}}var k=(""+new K()).slice(8,-1);«k»`,
  `class K{[Symbol.toPrimitive](){return "constructor"}}var k=""+new K();«k»`,
  `function K(v){this.v=v}K.prototype.toString=function(){return this.v};var k=""+new K("constructor");«k»`,
  `var k=new String("constructor")+"";«k»`,
  `var k=Object("constructor").valueOf();«k»`,
  `var k=[..."constructor"].join("");«k»`,
  `function tag(s){return s[0]}«tag\`constructor\`»`,
  `function tag(s){return s.raw[0]}«tag\`constructor\`»`,
  `function tag(s,v){return v}«tag\`x\${"constructor"}\`»`,
  `function* g(){yield "constructor"}for(var k of g())«k»`,
  `function* g(){var x=yield 1;«x»}var i=g();i.next();i.next("constructor")`,
  `var s=new Map([["constructor",1]]);s.forEach(function(v,k){«k»})`,
  `var s=new Map([["constructor",1]]);«s.keys().next().value»`,
  `var g=Object.groupBy(["constructor"],x=>x);for(var k in g)«k»`,
  `var p=await Promise.resolve("constructor");«p»`,
  `var x;x??="constructor";«x»`,
  `var x=["b","constructor"].sort()[1];«x»`,
  `var x=["b","constructor"].reduce(function(p,c){return c});«x»`,
  `var x=["b"].concat("constructor")[1];«x»`,
  `try{null.constructor}catch(e){}var x=Symbol.for("constructor");«Symbol.keyFor(x)»`,
  `var y="constructor";var x=("x"+y).slice(1);«x»`,
  `var y="constructor";var x=\`x\${y}\`.slice(1);«x»`,
  `var o={get k(){return "constructor"}};«o.k»`,
  `var o=Object.getOwnPropertyDescriptor({k:"constructor"},"k").value;«o»`,
  `var f=function(k){«k»}.bind(null,"constructor");f()`,
  `function f(k){«k»}Reflect.apply(f,null,["constructor"])`,
  `function f(k){this.k=k}var o=Reflect.construct(f,["constructor"]);«o.k»`,
  `function f(...k){«k[0]»}f("constructor")`,
  `var e=new Error("constructor");«String(e).slice(7)»`,
  `var p=new Proxy({},{has(t,k){«k»;return true}});"constructor" in p`,
  `var x="constructor".padEnd(3);«x»`,
  `var x=eval("'constructor'");«x»`,
  `var x=[1,2].toString.call(["constructor"]);«x»`,
  `var x=String.prototype.trim.call({toString(){return "constructor"}});«x»`,
  `var x=[{toString(){return "constructor"}}]+"";«x»`,
  `var {...r}={constructor:1};for(var k in r)«k»`,
  `var o={};o.constructor=5;var b={};for(var k in o)b[k]=o[k];«Object.keys(b)[0]»`,
  `«"constructor"["slice"](0)»`,
  `var t=Object.prototype.toString;«t.call({get [Symbol.toStringTag](){return "constructor"}}).slice(8,-1)»`,
  `var t=Object.prototype.toString;«t.call({[Symbol.toStringTag]:"constructor"}).slice(8,-1)»`,
  `class K{}K.prototype[Symbol.toStringTag]="constructor";«(new K()+"").slice(8,-1)»`,
  // (#10782) The built-in gets its object before the analysis has met the text.
  `var s={v:"x"},k=s.v.concat("");(function(){s.v="constructor"})();k=s.v.concat("");«k»`,
  `var t=Object.prototype.toString,o={};function f(){return t.call(o)}f();(function(){o[Symbol.toStringTag]="constructor"})();«f().slice(8,-1)»`,
  // (#10885) What the language makes of known texts alone.
  `var a="con";«\`\${a}structor\`»`,
  `var k="con"+"structor";«k»`,
  `var x="con";x+="structor";«x»`,
  `«"con%s".replace("%s","structor")»`,
  `«"con-structor".replace("-","")»`,
  `«"c0nstruct0r".replaceAll("0","o")»`,
  `var x="CONSTRUCTOR".toLowerCase();«x»`,
  `«"con".concat("struct","or")»`,
];

/** Known only where the program also has the whole text, wherever that goes. This holds for (#9943), too. */
const BESIDE: readonly string[] = [
  `«["con","structor"].join("")»`,
  `var o={toString(){return "structor"}};«"con"+o»`,
  `var e=Object.entries({constructor:1});«e[0][0]»`,
  `var s=JSON.stringify({constructor:1});«s.slice(2,-4)»`,
  `"x,constructor".split(",").forEach(function(m){if(m.length>2)«m»})`,
  `var p=new Proxy({},{get(t,k){«k»}});p.constructor`,
  `«"con%s".replaceAll("%s",()=>"structor")»`,
  `«"con".padEnd(11,"structor")»`,
  `«"structor".padStart(11,"con")»`,
  `«"con_structor".split("_").join("")»`,
  `var k="";for(var p of "con-struct-or".split("-"))k+=p;«k»`,
  `«Object.values({["con"+"structor"]:function(){}})[0].name»`,
  `class A{["con"+"structor"]=function(){}}«Object.values(new A())[0].name»`,
];

/** Where the program has the whole text elsewhere, the analysis takes no text that is made of these for it. */
const CUT: readonly string[] = [
  `"a constructor".slice(2)`,
  `"c"+"onstructor".slice(0)`,
  `"rotcurtsnoc".split("").reverse().join("")`,
  `decodeURIComponent("%63onstructor")`,
];

describe("#9698 what a computed name of the constructor runs", () => {
  it.each([...FOUND, ...BESIDE.map((each) => ELSEWHERE + each)])("is known: %s", async (statements) => {
    const { wrong, calls } = await comparedWithNode(naming(statements));
    expect({ wrong, ran: calls > 0 }).toEqual({ wrong: [], ran: true });
  });

  it.each([...BESIDE, ...CUT.map((key) => `${ELSEWHERE}«${key}»`)])("is not known: %s", async (statements) => {
    const { wrong } = await comparedWithNode(naming(statements));
    expect(wrong).toEqual(["function(){ran()}"]);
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
