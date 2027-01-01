// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10134: behind a condition on a variable, the variable is what the condition leaves. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { ts } from "../src/ts-api.js";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { checkScript } from "./helpers/sealed-programs.js";

/** The types that each `seen(…)` gets, in the order of the calls. */
function seen(source: string): string[] {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": source }, "./a.js", undefined, { allowJs: true });
  const known = knownTypes(entryFile, checker, { isCompiled: true, isScript: true });
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === "seen") {
      const { types, open } = known.expression(node.arguments[0]!);
      const names = [...types].map((type) => (typeof type === "string" ? type : type.code ? "function" : "object"));
      found.push([...new Set(names), ...(open ? ["?"] : [])].sort().join(" "));
    }
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  return found;
}

/** `x` is null, undefined, a text, a number, an object or a function. */
const given = (body: string, parameters = "x"): string =>
  `(function () { function seen() {} function f(${parameters}) { ${body} }
f(null); f(undefined); f("text"); f(1.5); f({ a: 1 }); f(seen); })();`;

/** What is left of `x` at each `seen(x)`. */
const LEFT: Record<string, readonly string[]> = {
  "if (x === null) seen(x); else seen(x);": ["null", "function number object string undefined"],
  "if (x == null) return; seen(x);": ["function number object string"],
  "if (undefined !== x) { seen(x); } else { seen(x); }": ["function null number object string", "undefined"],
  "if (x === void 0) throw 1; else if (x !== null) seen(x);": ["function number object string"],
  'if (typeof x === "string") return seen(x); seen(x);': ["string", "function null number object undefined"],
  'if (typeof x != "object") seen(x); else seen(x);': ["function number string undefined", "null object"],
  "if (x) seen(x); else seen(x);": ["function number object string", "null number string undefined"],
  "if (!x) seen(x); else seen(x);": ["null number string undefined", "function number object string"],
  'x && typeof x !== "function" && seen(x);': ["number object string"],
  "x === null || x === undefined || seen(x);": ["function number object string"],
  "x === null ? seen(x) : seen(x);": ["null", "function number object string undefined"],
  'if (!(x === null || typeof x === "number")) seen(x);': ["function object string undefined"],
  "for (var i = 0; i < 2; i++) { if (x === null) continue; seen(x); }": ["function number object string undefined"],
  "var y = x; if (y === null) return; seen(y);": ["function number object string undefined"],
  "if (x === null) { if (i) return; else throw 1; } var i; seen(x);": ["function number object string undefined"],
};

/** Where null may not be left out at the last `seen(x)`. */
const KEPT: readonly string[] = [
  "if (x === null) x = 1; seen(x);",
  "if (x !== null) { x = null; seen(x); }",
  "if (x === null) i = 1; var i; seen(x);",
  "if (x === null) { if (i) return; } var i; seen(x);",
  "if (x === null || i) seen(x); var i;",
  "if (x === null && i) return; var i; seen(x);",
  "if (x === null) arguments[0] = 1; else { arguments[0] = null; seen(x); }",
  "if (x !== null) { h(); } function h() { seen(x); }",
  "l: { if (x === null) break l; } seen(x);",
  "var undefined = 1; if (x === undefined) return; seen(x);",
  "do { if (x === null) break; } while (0); seen(x);",
  "switch (1) { case 0: if (x === null) return; case 1: seen(x); }",
  "for (var y = 1; ; ) { if (y === null) return; seen(x); break; }",
  "try { if (x === null) return; } finally { seen(x); }",
];

/** Each calls `ran` where a condition leaves something. */
const RUNS: readonly string[] = [
  `function f(x){if(x===undefined)ran()};f()`,
  `var o={};o[Symbol.iterator]=1;function f(x){if(x===undefined)g(x)};function g(x){if(!x)ran()};f(o[Symbol.match])`,
  `function f(x){if(x==null)g(x)};function g(x){if(x===undefined)ran()};f()`,
  `function f(x){if(typeof x==="function")x()};f(ran);f(1)`,
  `function f(x){if(typeof x!=="object")x()};f(new Proxy(()=>ran(),{}))`,
  `function f(x){if(typeof x==="function")x()};f((()=>ran()).bind(1))`,
  `class A{static go(){ran()}};function f(x){if(typeof x==="function")x.go()};f(A)`,
  `function*g(){for(var i=0;i<2;i++){var x=i?()=>ran():null;yield ()=>{if(x!==null)return;it.next();x()}}}var it=g();it.next().value()`,
  `function f(x){if(x===null)return;(()=>x())()};f(()=>ran())`,
  `function f(x){if(!x)return;h();function h(){x()}};f(()=>ran())`,
  `for(var x of [null,()=>ran()]){if(x===null)continue;x()}`,
  `function f(x=()=>ran()){if(x===null)return;x()};f()`,
  `function f({x}){if(x===null)return;x()};f({x:()=>ran()})`,
  `function f(x,x){if(x===null)return;x()};f(null,()=>ran())`,
  `function f(x){var x;if(x===null)return;x()};f(()=>ran())`,
  `function f(x){if(typeof x==="boolean")x.go()};Boolean.prototype.go=()=>ran();f(true)`,
  `function f(x){if(x instanceof Object)return;if(typeof x==="object")ran()};f(null)`,
];

const HASH = `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
function own() { return "p" + this.x; }
function hash(o) {
  if (o === null) return "null"; else if (o === undefined) return "undefined";
  else if (typeof o === "number") return "n" + o; else if (o.getHash) return o.getHash();
  return own.call(o);
}
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  out.push(hash(null), hash(), hash(5), hash(p), hash(p), hash(new P(2)), p.x);
  return out.join();
}`;

/** Bodies of `f(x)` whose condition asks for a type that `x` never has. */
const NEVER: readonly string[] = [
  `if (typeof x === "number") return x + 1; return 2;`,
  `if (typeof x !== "string") return x + 1; return x.length;`,
  `return typeof x === "number" ? x + 1 : x.length;`,
  `var y = 0; if (typeof x === "function") { return x; } return 2.5;`,
  `if (typeof x == "undefined") return (x === undefined ? typeof x : 1); return 2;`,
  `if (x === null) return x; return 2;`,
  `if (!x) return x + 1; return 2;`,
];

/** What `f(x)` does with an undefined that the analysis does not say, where a condition has ruled the objects out. */
const UNSAID: readonly string[] = [
  `if (!x) return 1 + x; return x.text();`,
  `if (!x) return "" + x; return x.text();`,
  `if (x) return x.text(); var y = x || 5; return y + 1;`,
  `return typeof x === "object" ? x.text() : String(x);`,
];

const POINT = `function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
P.prototype.text = function () { return "P" + this.x; };`;

describe("#10134 values behind conditions", () => {
  it.each(Object.entries(LEFT))("%s", (body, left) => expect(seen(given(body))).toEqual(left));

  it.each(KEPT)("does not leave out null: %s", (body) => expect(seen(given(body)).at(-1)).toContain("null"));

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });

  it("keeps the layout of an object that is told apart from null", () => checkScript(HASH, ["P"]));

  it.each(NEVER)("a condition that never holds: %s", (body) =>
    checkScript(
      `${POINT}
function f(x) { ${body} }
function test() { return [f("a"), f("bc"), new P(1).next().text()].join(); }`,
      ["P"],
    ),
  );

  it.each(UNSAID)("an undefined that is not known: %s", (body) =>
    checkScript(
      `${POINT}
var o = { [Symbol.iterator]: new P(1) };
for (var key in o[Symbol.iterator]);
function f(x) { ${body} }
function test() { return [f(new P(1).next()), f(o[Symbol.iterator]), f(o[Symbol.match])].join(); }`,
      [],
    ),
  );

  it("a number is left of a number and an object, and the undefined that is not known", () =>
    checkScript(
      `${POINT}
var o = { [Symbol.iterator]: new P(1) };
function f(x) { if (!x) return String(x); return typeof x; }
function test() { return [f(0), f(new P(1).next()), f(o[Symbol.match])].join(); }`,
      ["P"],
    ));
});
