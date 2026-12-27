// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2660: a local that holds an instance of a constructor function, in the shape of Acorn's `this.startNode()`.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const rows: [title: string, source: string][] = [
  [
    "a method answers the instance, whose fields are read and written",
    `
function Node(pos) { this.kind = 0; this.start = pos; this.end = 0; }
function P() { this.pos = 10; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
pp.build = function () { var node = this.startNode(); node.end = node.start + 5; return node.end; };
export function test() { var p = new P(); return p.build(); }
`,
  ],
  [
    "a method call on the instance",
    `
function Node(pos) { this.start = pos; }
Node.prototype.twice = function () { return this.start * 2; };
function P() { this.pos = 21; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
pp.callTwice = function () { var node = this.startNode(); return node.twice(); };
export function test() { var p = new P(); return p.callTwice(); }
`,
  ],
  [
    "null assigned over the instance",
    `
function Node(pos) { this.start = pos; }
function P() { this.pos = 5; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
pp.maybe = function (c) {
  var node = this.startNode();
  if (c) { node = null; }
  return node === null ? -1 : node.start;
};
export function test() { var p = new P(); return p.maybe(1) * 100 + p.maybe(0); }
`,
  ],
  [
    "a number assigned over the instance",
    `
function Node(pos) { this.start = pos; }
function P() { this.pos = 7; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
pp.swap = function () { var node = this.startNode(); node = 42; return node; };
export function test() { var p = new P(); return p.swap(); }
`,
  ],
  [
    "as an argument, an array element, a field and a result",
    `
function Node(pos) { this.start = pos; }
function P() { this.pos = 4; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
function readStart(n) { return n.start; }
pp.flow = function () {
  var node = this.startNode();
  var viaArg = readStart(node);          // argument position
  var arr = [node];                       // array element
  var viaArr = arr[0].start;              // round-trip
  this.cur = node;                        // field store
  var viaField = this.cur.start;
  return viaArg * 100 + viaArr * 10 + viaField;
};
pp.give = function () { var node = this.startNode(); return node; }; // return position
export function test() {
  var p = new P();
  var direct = p.flow();
  var returned = p.give();
  return direct * 10 + (returned === null ? 0 : 1);
};
`,
  ],
  [
    "declared in one branch, read after it",
    `
function Node(pos) { this.start = pos; }
function P() { this.pos = 3; this.cur = new Node(1); }
var pp = P.prototype;
pp.cond = function (c) {
  if (c) { var node = this.startNode(); }
  return typeof node;                    // c=false ⇒ undefined, must stay undefined
};
pp.startNode = function () { return new Node(this.pos); };
export function test() {
  var p = new P();
  return (p.cond(0) === "undefined" ? 1 : 0) * 10 + (p.cond(1) === "object" ? 1 : 0);
};
`,
  ],
  [
    "a field that only some instances have",
    `
function Node(pos) { this.start = pos; if (pos > 100) { this.opt = pos; } }
function P() { this.pos = 4; this.cur = new Node(1); }
var pp = P.prototype;
pp.startNode = function () { return new Node(this.pos); };
pp.roundTrip = function () {
  var node = this.startNode();
  var before = node.opt === undefined ? 1 : 0;   // unset ⇒ undefined
  node.opt = 9;                                   // typed write must set the presence bit
  var after = node.opt === 9 ? 1 : 0;
  return before * 10 + after;
};
export function test() { var p = new P(); return p.roundTrip(); }
`,
  ],
  [
    "returned from a plain function",
    `
function F(n) { this.v = n; }
F.prototype.m = function () { return this.v; };
function make(n) { return new F(n); }
export function test() { var x = make(42); return x.m(); }
`,
  ],
  [
    "through an array element",
    `
function F(n) { this.v = n; }
F.prototype.m = function () { return this.v; };
export function test() { var arr = [new F(42)]; var x = arr[0]; return x.m(); }
`,
  ],
  [
    "a field that a method adds",
    `
function F(n) { this.v = n; }
F.prototype.stash = function () { this.extra = this.v + 1; };
F.prototype.read = function () { return this.extra; };
export function test() { var x = new F(41); x.stash(); return x.read(); }
`,
  ],
];

it.each(rows)("%s", async (_title, source) => {
  const { test } = await js2Exports(source, { fileName: "t.mjs", allowJs: true });
  expect(test!()).toBe(nodeExports(source).test!());
});
