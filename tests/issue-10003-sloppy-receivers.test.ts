// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10003 — a sloppy method that also passes on what its caller gave it as `this` keeps the shortcuts of the strict one.
// The receivers that differ between the two are checked against node, the shortcuts are read from the emitted module.
import { describe, expect, it } from "vitest";
import { MANY_CALLS, MANY_METHODS } from "./helpers/many-methods.js";
import { ORDINARY_INSTANCES } from "./helpers/ordinary-instances.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

/** `keyword` calls a value, for which it reads the receiver its caller passed again, and then uses its own `this`. */
const scanner = (body: string, directive = "") => `${directive}${ORDINARY_INSTANCES}
var out = "";
function put(v) { out += String(v) + ";"; }
function wordTest(words) { return function (word) { return words.indexOf(word) >= 0 } }
var isKeyword = wordTest(["if", "do"]);
function Scanner(text) { this.text = text; this.pos = 0; this.end = text.length; this.found = 0 }
var pp = Scanner.prototype;
pp.peek = function () { return this.pos < this.end ? this.text.charCodeAt(this.pos) : -1 };
pp.word = function () {
  while (this.peek() === 32) this.pos++;
  var from = this.pos;
  while (this.peek() > 32) this.pos++;
  return this.text.slice(from, this.pos);
};
pp.keyword = function () {
  var word = this.word();
  if (isKeyword(word)) this.found++;
  return word + this.found + this.peek();
};
pp.pair = function () { return this.keyword() + "," + this.keyword() + this.pos };
${MANY_METHODS}
var r = new Scanner("if a do b");
put([r.keyword(), r.pair()]);
${MANY_CALLS}
${body}
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a method called without its object",
    `text = "do"; pos = 0; end = 2; found = 5; peek = pp.peek; word = pp.word; keyword = pp.keyword; var pair = r.pair; put(pair()); put(found); delete globalThis.pos;`,
  ],
  [
    "primitive receivers",
    `Number.prototype.word = function () { return "if" }; Number.prototype.peek = function () { return typeof this };
Number.prototype.keyword = pp.keyword;
put(pp.pair.call(4)); put(pp.keyword.call(-0));`,
  ],
  [
    "an array, a function and an instance of another prototype",
    `[[], function () {}, Object.create(pp)].forEach(function (o) { o.word = pp.word; o.peek = pp.peek; o.keyword = pp.keyword; o.text = "do it"; o.pos = 0; o.end = 5; o.found = 1; put([pp.pair.call(o), o.found, o.pos]) });`,
  ],
  [
    "a method that throws in the call and is called again",
    `r.pos = 0; r.word = function () { throw "no" }; try { r.pair() } catch (e) { put(e + r.pos) } delete r.word; put(r.pair());`,
  ],
  [
    "functions with own properties beside the name that is read from their prototype",
    `function F() { return "F" } for (var i = 0; i < 40; i++) { F["p" + i] = i; put(F.call()) }
F.call = function () { return "own" }; put(F.call()); delete F.call; put(F.call());
Function.prototype.p99 = "far"; put(F.p99); put(F.p98); delete Function.prototype.p99; put(F.p99);`,
  ],
];

const VIEW = "__views";
const compiled = async (directive: string) => {
  const { wat } = await compileAfterRpc(scanner("", directive), { ...runnerOptions(), emitWat: true });
  return { wat: wat!, views: watFunctionNames(wat!).filter((name) => name.endsWith(VIEW)) };
};

describe("#10003 `this` of sloppy methods", () => {
  it.each(ROWS)("%s", (_, body) => agreesWithNode(scanner(body), true, runnerOptions(), freshRealmOut), SLOW);

  it(
    "sloppy methods pass the fields of a receiver on like strict ones",
    async () => {
      const [sloppy, strict] = [await compiled(""), await compiled('"use strict";\n')];
      expect(sloppy.views).toEqual(strict.views);
      // `peek`, `word` and `keyword` have an entry for a receiver with a layout. Only `keyword` keeps its own body beside
      // it, for every other receiver, and returns early from the entry.
      const methods = sloppy.views
        .filter((name) => name.includes("__closure_"))
        .map((name) => name.slice(0, -VIEW.length));
      expect(methods).toHaveLength(3);
      const keepsBody = (wat: string) => methods.filter((name) => /^\s*return$/m.test(watFunction(wat, name)));
      expect(keepsBody(sloppy.wat)).toHaveLength(1);
      expect(keepsBody(strict.wat)).toHaveLength(0);
    },
    SLOW,
  );
});
