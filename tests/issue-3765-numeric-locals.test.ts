// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3765 locals that hold numbers, or do not, answer as in Node", () => {
  itAnswersAsNode([
    [
      "tokenizer",
      `function Tok(input) { this.input = input; this.pos = 0; this.acc = 0; }
Tok.prototype.nextCode = function () {
  var c = this.input.charCodeAt(this.pos);
  this.pos = this.pos + 1;
  return c;
};
Tok.prototype.run = function () {
  while (this.pos < this.input.length) { this.acc = this.acc + this.nextCode(); }
  return this.acc;
};
function drive(s) { var t = new Tok(s); return t.run(); }
export function main() { return drive("hello world"); }`,
      { main: [] },
    ],
    [
      "a number local passed to an untyped helper",
      `function isAscii(c) { return c >= 0 && c <= 127; }
function scan(input) {
  var c = input.charCodeAt(0);
  return isAscii(c);
}
export function main() { return scan("A"); }`,
      { main: [] },
    ],
    [
      "a number local in a switch",
      `function classify(input) {
  var ch = input.charCodeAt(0);
  switch (ch) {
    case 10: return 1;
    case 32: return 2;
    case 65: return 3;
    default: return 4;
  }
}
export function main() { return classify("A"); }
export function newline() { return classify("\\n"); }
export function space() { return classify(" "); }
export function other() { return classify("z"); }`,
      { main: [], newline: [], space: [], other: [] },
    ],
    [
      "a number parameter in a switch",
      `function classify(ch) {
  switch (ch) {
    case 10: return 1;
    case 32: return 2;
    case 65: return 3;
    default: return 4;
  }
}
export function main() { return classify("A".charCodeAt(0)); }`,
      { main: [] },
    ],
    [
      "a local captured by a nested closure",
      `function Tok(input) { this.input = input; this.pos = 0; }
Tok.prototype.nextCode = function () {
  var c = this.input.charCodeAt(this.pos);
  this.pos = this.pos + 1;
  var get = function () { return c; };
  return get();
};
function drive(s) { var t = new Tok(s); return t.nextCode(); }
export function main() { return drive("A"); }`,
      { main: [] },
    ],
    [
      "a local read before its own declaration",
      `function Tok(input) { this.input = input; this.pos = 0; this.flag = 0; }
Tok.prototype.nextCode = function () {
  if (this.flag) { return c; }
  var c = this.input.charCodeAt(this.pos);
  this.pos = this.pos + 1;
  return c;
};
function drive(s) { var t = new Tok(s); return t.nextCode(); }
export function main() { return drive("A"); }`,
      { main: [] },
    ],
    [
      "a self-referencing initializer (`var c = c + 1`)",
      `function Tok(n) { this.n = n; }
Tok.prototype.step = function () {
  var c = c + 1;
  return c;
};
function drive(n) { var t = new Tok(n); return t.step(); }
export function main() { return drive(1); }`,
      { main: [] },
    ],
    [
      "a local that holds a number and a text",
      `function Tok(input) { this.input = input; this.pos = 0; this.flag = 0; }
Tok.prototype.nextCode = function () {
  var c = this.input.charCodeAt(this.pos);
  if (this.flag) { c = "not a number"; }
  this.pos = this.pos + 1;
  return c;
};
function drive(s) { var t = new Tok(s); return t.nextCode(); }
export function main() { return drive("A"); }`,
      { main: [] },
    ],
    [
      "a boolean local, which is no 1 or 0 as text",
      `function Tok(n) { this.n = n; }
Tok.prototype.describe = function () {
  var b = this.n < 10;
  return "" + b;
};
function drive(n) { var t = new Tok(n); return t.describe(); }
export function main() { return drive(1); }`,
      { main: [] },
    ],
    [
      "locals that are only assigned to each other",
      `function Tok(n) { this.n = n; }
Tok.prototype.step = function () {
  var a = b;
  var b = a;
  return a;
};
function drive(n) { var t = new Tok(n); return t.step(); }
export function main() { return drive(1); }`,
      { main: [] },
    ],
    [
      "two locals of one name",
      `function Tok(input) { this.input = input; this.pos = 0; }
Tok.prototype.nextCode = function () {
  var c = this.input.charCodeAt(this.pos);
  this.pos = this.pos + 1;
  return c;
};
Tok.prototype.label = function () {
  var c = "tok:" + this.pos;
  return c;
};
function drive(s) { var t = new Tok(s); return t.nextCode() + t.label().length; }
export function main() { return drive("A"); }`,
      { main: [] },
    ],
    [
      "joined",
      `function Tok(input) { this.input = input; this.pos = 0; }
Tok.prototype.nextCode = function () {
  var c = this.input.charCodeAt(this.pos);
  this.pos = this.pos + 1;
  return c;
};
const parts = ["A", "B"];
const SRC = parts.join("");
function drive(s) { var t = new Tok(s); return t.nextCode(); }
export function main() { return drive(SRC); }`,
      { main: [] },
    ],
  ]);
});
