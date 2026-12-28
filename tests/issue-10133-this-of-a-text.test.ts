// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10133: a sloppy function finds a String object in its `this` where it is called on a text, and so on. */
import { describe, expect, it } from "vitest";
import { comparedWithNode } from "./helpers/functions-that-run.js";
import { checkScript } from "./helpers/sealed-programs.js";

const program = (added: string, use: string): string => `
function P(x) { this.x = x; }
P.prototype.next = function () { return new P(this.x + 1); };
P.prototype.text = function () { return "P" + this.x; };
${added}
function test() {
  var p = new P(1), out = [];
  for (var i = 0; i < 3; i++) p = p.next();
  ${use}
  return out.join() + p.text();
}`;

/** What is added to a prototype, and what it is called on. */
const ADDED: Record<string, readonly [string, string]> = {
  "a text": [
    `String.prototype.text = function () { return this.charAt(0) + this.length + this[1] + typeof this; };`,
    `out.push("abc".text());`,
  ],
  "a number": [
    `Number.prototype.text = function () { return this.toFixed(1) + (this + 1) + typeof this; };`,
    `out.push((5).text(), (1.5).text());`,
  ],
  "a boolean": [
    `Boolean.prototype.text = function () { return this.valueOf() ? "yes" : "no" + typeof this; };`,
    `out.push(true.text(), false.text());`,
  ],
  "a text or an object": [
    `String.prototype.text = function () { return "S" + this.length; };`,
    `for (i = 0; i < 4; i++) out.push([p, "ab"][i % 2].text());`,
  ],
  "a text that is not itself": [
    `String.prototype.same = function (other) { return this === other || this == other; };`,
    `out.push("a".same("a"), "a".same("b"));`,
  ],
  "a text whose object gets a property": [
    `String.prototype.kept = function () { this.seen = (this.seen || 0) + 1; return this.seen; };`,
    `out.push("a".kept(), "a".kept());`,
  ],
  "a text by call": [
    `function first() { return this[0] + this.concat("!"); }`,
    `out.push(first.call("xy"), first.apply("z", []));`,
  ],
};

/** Each calls `ran` through an object that stands for a primitive. */
const RUNS: readonly string[] = [
  `String.prototype.go=function(){return this.valueOf()};String.prototype.valueOf=function(){ran()};"a".go()`,
  `String.prototype.go=function(){return this+""};String.prototype.valueOf=function(){ran();return ""};"a".go()`,
  `String.prototype.go=function(){this.run=()=>ran();this.run()};"a".go()`,
  `String.prototype.go=function(){return this};String.prototype.run=function(){ran()};"a".go().run()`,
  `String.prototype.go=function(){for(const c of this)c.run()};String.prototype.run=function(){ran()};"a".go()`,
  `String.prototype.go=function(){this[0].run()};String.prototype.run=function(){ran()};"a".go()`,
  `Number.prototype.go=function(){this.constructor.run()};Number.run=()=>ran();(1).go()`,
  `Boolean.prototype.go=function(){return ({})[this]};Boolean.prototype.toString=()=>{ran();return ""};true.go()`,
  `Symbol.prototype.go=function(){this.run()};Symbol.prototype.run=()=>ran();Symbol().go()`,
  `BigInt.prototype.go=function(){this.run()};BigInt.prototype.run=()=>ran();(1n).go()`,
  `Object.assign("a",{run(){ran()}}).run()`,
  `String.prototype.run=()=>ran();Object.assign("a",{}).run()`,
  `String.prototype.run=()=>ran();Array.prototype.forEach.call("ab",(c,i,all)=>all.run())`,
  `Number.prototype.run=()=>ran();Array.prototype.fill.call(5,1).run()`,
  `function go(){if(this instanceof String)ran()};go.call("")`,
  `function go(){if(typeof this==="object")ran()};go.call(1)`,
  `function go(){this.run()};Object.prototype.run=()=>ran();go.call("");delete Object.prototype.run`,
  `function go(){return ()=>this};String.prototype.run=()=>ran();go.call("")().run()`,
  `function go(){"use strict";if(typeof this==="string")ran()};go.call("")`,
];

describe("#10133 `this` for a primitive value", () => {
  it.each(Object.entries(ADDED))("keeps the layouts of a program that calls a function on %s", (_name, [added, use]) =>
    checkScript(program(added, use), ["P"]),
  );

  it.each(RUNS)("knows what runs in Node: %s", async (code) => {
    const { wrong, calls } = await comparedWithNode(code);
    expect(wrong).toEqual([]);
    expect(calls).toBeGreaterThan(0);
  });
});
