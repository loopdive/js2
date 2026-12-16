// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("parses dynamic text into the realm's own arrays, properties and primitives", async () => {
  await agreesWithNode(
    `
var parse = JSON.parse;
var rows = parse('[1,{"data":[true,null],"a":0,"a":9,"__proto__":2}]');
var own = Object.getOwnPropertyDescriptor(rows[1], "__proto__");
var out = String(rows.length === 2 && rows[0] === 1 && rows[1].data[0] === true
  && rows[1].data[1] === null && rows[1].a === 9 && own.value === 2
  && own.enumerable && own.configurable && own.writable);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("uses String conversion, the realm's SyntaxError, and the callable read from the receiver", async () => {
  await agreesWithNode(
    `
var ns = JSON, parse = ns.parse, converted = 0;
var input = {toString: function () { converted++; return "1e-7"; }};
var n = parse(input, {});
var syntax = false;
try { parse("[1,]"); } catch (e) { syntax = e instanceof SyntaxError; }
var first="", second="";
try { parse('"bad' + String.fromCharCode(92) + 'x"'); } catch(e) { first=e.message; }
try { parse('0 x'); } catch(e) { second=e.message; }
ns.parse = function (s) { return s; };
var out = String(n === 1e-7 && converted === 1 && syntax && ns.parse("bad") === "bad"
  && first.length>0 && second.length>0 && first!==second
  && parse("5e-324") === 5e-324 && parse("1.7976931348623157e308") === 1.7976931348623157e308);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("finds the methods and brand of a dynamically parsed array without a source array witness", async () => {
  await agreesWithNode(
    `
var xs=JSON.parse("[1,2]");
var out=String(typeof xs.pop === "function" && xs.join("-") === "1-2" && xs.pop() === 2
  && Object.prototype.toString.call(xs) === "[object Array]" && xs.length === 1);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("rounds decimal input once, including exact midpoints and discarded nonzero tails", async () => {
  const tie = "1.00000000000000011102230246251565404236316680908203125";
  const values = [
    "1.1e-100",
    tie,
    tie + "0".repeat(900) + "1",
    "185961754.0459071921e211",
    "1.7976931348623159e308",
    "2.4703282292062327e-324",
    "2.4703282292062328e-324",
    "0." + "0".repeat(1100) + "1e1101",
    "-1e-999999999999999",
    "1e9999999999999",
  ];
  const checks = values.map((text) => {
    const expected = Number(text);
    return Object.is(expected, -0)
      ? `1 / p(${JSON.stringify(text)}) === -Infinity`
      : `p(${JSON.stringify(text)}) === ${expected}`;
  });
  await agreesWithNode(
    `var p=JSON.parse; var out=String(${checks.join(" && ")});`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("calls a reviver on the holder in postorder with the original primitive token where still applicable", async () => {
  await agreesWithNode(
    `
var visited="", sources="", seenThis=false, p=JSON.parse;
var result=p('{"a":1.20,"b":[3,4],"c":5}',function(key,v,context){
  visited+="|"+key;
  if (key==="a") { seenThis=this.b.length===2; this.c=9; return v+1; }
  if (key==="0") { sources+=context.source; return undefined; }
  if (key==="1") return v+1;
  if (key==="c") { sources+=typeof context.source; return v; }
  return v;
});
var rootSource=p("  -0e3 ",function(k,v,c){return c.source;});
var out=String(visited==="|a|0|1|b|c|" && sources==="3undefined" && seenThis
  && result.a===2.2 && result.b.length===2 && !(0 in result.b) && result.b[1]===5 && result.c===9 && rootSource==="-0e3");`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("visits substituted function properties, ignores rejected definitions and propagates callback exceptions", async () => {
  await agreesWithNode(
    `
var visit=JSON.parse, f=function(){}; f.x=5;
var result=visit('[1,2,3]',function(k,v) {
  if(k==="0"){this[1]=f; Object.defineProperty(this,"2",{configurable:false});}
  if(k==="x")return v+1;
  if(k==="2")return 33;
  return v;
});
var thrown={},caught;
try {visit('[1]',function(){throw thrown;});} catch(e) {caught=e;}
var out=String(result[1]===f && f.x===6 && result[2]===3 && caught===thrown);`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

// The reviver's three-argument dispatcher must exist though the program reads no built-in as a value.
it("answers a direct call, with and without a reviver, in a program that holds no built-in as a value", async () => {
  await agreesWithNode(
    `
var bumped=JSON.parse('{"a":1}',function(k,v){return typeof v==="number"?v+1:v;});
var out=String(JSON.parse("[1,2,3]").length)+bumped.a;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
