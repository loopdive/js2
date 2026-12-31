// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10050: an operator or a key that converts an object only calls its conversion methods. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { check } from "./helpers/sealed-programs.js";

/** Holds a point; the program below reads and changes both, which gives them layouts. */
const HOLDER = `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
function H(p) { this.p = p; this.n = 0; }
H.prototype.step = function () { this.p = this.p.next(); this.n = this.n + 1; return this; };
function id(v) { return v; }
`;
const program = (methods: string, use: string): string => `${HOLDER}${methods}
function test() {
  var h = new H(new P(1)), out = [];
  for (var i = 0; i < 3; i++) h.step();
  ${use}
  return out.join() + h.p.x + h.n;
}`;

/** What converts `H` by an operator or a key, which must cost neither `P` nor (#10199) `H` its layout. */
const LEAVES: Record<string, string> = {
  "a key": `var o = {}; o[id(h)] = 1; out.push(Object.keys(o));`,
  "a comparison": `out.push(id(h) < 3, h == "[object Object]");`,
  "a product": `out.push(id(h) * 2);`,
  "a template": "out.push(`${id(h)}`);",
};

const TO_TEXT = `toString(){ran();return ""}`;
/** Each runs `ran` through a conversion that a built-in makes of what it gets, or a method that a conversion calls. */
const RUNS: readonly string[] = [
  `var h={p:{${TO_TEXT}}};String([h.p])`,
  `var h={p:{${TO_TEXT}}};[[[h.p]]]+""`,
  `var o={};o[[[{${TO_TEXT}}]]]=1`,
  `[[{${TO_TEXT}}]]<"a"`,
  `var h={p:{${TO_TEXT}},toString(){return ""+this.p}};({})[h]`,
  `var h={p:{${TO_TEXT}},valueOf(){return this.p.toString()}};h*1`,
  `var h={p:{${TO_TEXT}},toString(){return [this.p].join()}};\`\${h}\``,
  `var h={toString:Array.prototype.toString,join:Array.prototype.join,length:1,0:{${TO_TEXT}}};h<1`,
  `var h={name:{${TO_TEXT}},message:"",toString:Error.prototype.toString};({})[h]`,
  `var e=new Error("");e.message={${TO_TEXT}};({})[e]`,
  `var h={source:{${TO_TEXT}},flags:"",toString:RegExp.prototype.toString};h*1`,
  `var h={get [Symbol.toStringTag](){ran();return ""}};h*1`,
  `var h={get toString(){ran();return ()=>""}};({})[h]`,
  `var h={[Symbol.toPrimitive]:(()=>{ran();return 1}).bind()};h<1`,
  `var h={toString:Function.prototype.call.bind(()=>{ran();return ""})};({})[h]`,
  `class A{${TO_TEXT}};class B extends A{};({})[new B]`,
  `var h=Object.create([{${TO_TEXT}}]);h*1`,
  `var h={p:{toJSON(){ran();return ""}}};JSON.stringify(h)`,
  `var h={p:{${TO_TEXT}}};Object.values(h).join()`,
  `var h={toString(){return {}},valueOf(){ran();return 1}};({})[h]`,
  `var h=new Proxy({${TO_TEXT}},{});({})[h]`,
  `var h=[{toLocaleString(){ran();return ""}}];h.toString=h.toLocaleString;({})[h]`,
  `var h=new Date(0);h.toString=Date.prototype.toJSON;h.toISOString=()=>{ran();return ""};({})[h]`,
];

describe("#10050 what a conversion reaches", () => {
  it.each(Object.entries(LEAVES))("keeps the layout of what an object holds that %s converts", (_name, use) =>
    check(program("", use), ["H", "P"]),
  );

  it("also where the program has the conversion method", () =>
    check(program(`H.prototype.toString = function () { return "h" + this.p.x; };`, LEAVES["a key"]!), ["H", "P"]));

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
