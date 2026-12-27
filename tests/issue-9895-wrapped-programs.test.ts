// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9895 — a program inside a function, as bundlers write it, keeps the method shortcuts of top-level strict code. Each
// row calls methods with the receivers that sloppy and strict code see differently, and is checked against node.
import { describe, expect, it } from "vitest";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

/** Only the instances of so large a prototype get a layout, and only named calls tell its size. */
const NUMBERS = Array.from({ length: 128 }, (_, i) => i);
const MANY_METHODS = NUMBERS.map((i) => `pp.many${i} = function () { return this.pos + ${i} };`).join(" ");
const MANY_CALLS = `put([${NUMBERS.map((i) => `r.many${i}()`).join(", ")}]);`;

const READER = `
  function Reader(text) { this.text = text; this.pos = 0; this.end = text.length; this.words = 0; this.kind = "none" }
  var pp = Reader.prototype;
  pp.peek = function () { return this.pos < this.end ? this.text.charCodeAt(this.pos) : -1 };
  pp.next = function () { var c = this.peek(); this.pos++; return c };
  pp.skip = function () { while (this.peek() === 32) this.next(); return this.pos };
  pp.word = function () {
    this.skip();
    var from = this.pos;
    while (this.peek() > 32) this.next();
    this.words++;
    return this.text.slice(from, this.pos);
  };
  pp.all = function () { var list = []; while (this.skip() < this.end) { list.push(this.word()); this.kind = "word" } return list };
  pp.state = function () { return [this.kind, this.words, this.pos, this.end].join() };`;

const wrapped = (body: string, directive = "") => `${ORDINARY_INSTANCES}
var out = "";
function put(v) { out += String(v) + ";"; }
var made = (function () {${directive}${READER}
  ${MANY_METHODS}
  var r = new Reader(" ab  cde f ");
  put(r.all()); put(r.state());
  ${MANY_CALLS}
${body}
  return r;
})();
put(made.state());
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a method called without its object",
    "var state = r.state; pos = 7; words = 8; put(state()); delete globalThis.pos;",
  ],
  [
    "primitive receivers",
    "pp.type = function () { return typeof this + this.end }; put([1, 'a', true].map(function (v) { return pp.type.call(v) }));",
  ],
  [
    "null and undefined",
    "end = 3; pp.global = function () { return this === globalThis && this.end }; put(pp.global.call(null)); put(pp.global.call());",
  ],
  [
    "a strict method that calls a sloppy one, and the reverse",
    `pp.strict = function () { "use strict"; return this === undefined ? "none" : this.state() };
  pp.both = function () { return this.strict() + this.kind }; put(r.both()); put((0, r.strict)()); put(r.strict.call(r));`,
  ],
  [
    "another object with the same methods",
    "var o = Object.create(pp); o.text = 'x y'; o.pos = 0; o.end = 3; o.words = 1; put(o.word()); put(o.state());",
  ],
  [
    "a method that is replaced",
    "pp.peek = function () { return -1 }; r.pos = 0; put(r.skip()); r.skip = function () { return this.end }; put(r.skip()); put(r.all.call(new Reader('')));",
  ],
  [
    "a method that throws and is called again",
    "pp.fail = function (x) { if (x) throw this.kind; return this.words }; try { r.fail(1) } catch (e) { put(e) } put(r.fail(0));",
  ],
  [
    "a call of a function made in place",
    "put((function (a) { return arguments.length + a })(1, 2)); put((function () { return arguments[1] + this.end })(1, 2, end = 4));",
  ],
  [
    "two functions with an alias of one name",
    `function two() { function B() { this.end = 9 } var pp = B.prototype; pp.state = function () { return "B" + this.end }; return new B() }
  put(two().state()); put(r.state()); put([two(), r].map(function (x) { return x.state() }));`,
  ],
];

describe("#9895 a program inside a function", () => {
  it.each(ROWS)("%s", (_, body) => agreesWithNode(wrapped(body), true, runnerOptions(), freshRealmOut), SLOW);

  it.each(["", ' "use strict";'])(
    "passes the fields of a receiver to the methods it calls%s",
    async (directive) => {
      const { wat } = await compileAfterRpc(wrapped("", directive), { ...runnerOptions(), emitWat: true });
      expect(watFunctionNames(wat!).filter((name) => name.includes("__views")).length).toBeGreaterThan(3);
    },
    SLOW,
  );
});
