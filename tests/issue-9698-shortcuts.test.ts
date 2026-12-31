// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9698: which code a parser gets for what it does most often. The answers alone do not tell: the general code gives the same. */
import { describe, expect, it } from "vitest";
import { answerAndCallsOf, engineAnswerOf } from "./helpers/sealed-programs.js";
import { BACKENDS, compiled, runs } from "./helpers/whole-program.js";

const KINDS = `function Kind(at) { this.at = at; }
Kind.prototype.more = function (by) { this.at += by; };
var kinds = { a: new Kind(1), b: new Kind(2), none: undefined };`;

/** The program as it stands gets the code that `sign` tells, and with `general` in the place of `«…»` it does not. */
interface Case {
  /** The function whose code counts. That is `test` where it gets a copy of the short function that it calls. */
  readonly name: string;
  readonly program: string;
  readonly general: string;
  readonly sign: (text: string) => boolean;
}

const CASES: Readonly<Record<string, Case>> = {
  "a call that gives `this`": {
    name: "run",
    program: `«»var rules = [function (by) { this.more(by); }, function () { this.at = 9; }];
      function run(kind, i) { return rules[i].call(kind, 2); }
      function test() { run(kinds.a, 0); run(kinds.b, 1); return kinds.a.at + kinds.b.at; }`,
    general: `Function.prototype.call = function (self, by) { self.at -= by; };`,
    sign: (text) => text.includes("__call_fn_method_1") && !text.includes("%Function.prototype.call%"),
  },
  "a `new` of a general object": {
    name: "make",
    program: `var names = "abcdefghijklmnopqrstuvwxyz".split("").map(function (c) { return "p" + c; });
      var Node = function Node(at) { this.type = ""; this.start = at; this.end = 0; };
      «»function make(at) { return new Node(at); }
      function test() {
        var out = [kinds.a.at];
        for (var i = 0; i < 30; i++) { var node = make(i); node[names[i % 26]] = i; out.push(Object.keys(node).length); }
        return out.join();
      }`,
    general: `if (names.length > 90) Node = function () {};`,
    sign: (text) => !text.includes("is-constructor"),
  },
  "one of the last of a list": {
    name: "test",
    program: `function Stack() { this.kinds = [kinds.a, kinds.b, kinds.b]; }
      function third(stack) { return stack.kinds[stack.kinds.length - «3»]; }
      function test() {
        var stack = new Stack(), sum = third(stack).at;
        stack.kinds.push(kinds.a); sum += 10 * third(stack).at; stack.kinds.pop();
        return sum + 100 * third(stack).at;
      }`,
    general: `(stack.kinds ? 3 : 2)`,
    sign: (text) => /i32\.const 3\s+i32\.sub/.test(text),
  },
  "a `switch` over instances": {
    name: "which",
    program: `function which(kind) { switch (kind) { case kinds.a: return "a"; case kinds.b: return "b"; default: return "d"; } }
      function test() { return which(kinds.a) + which(kinds.b) + which(kinds.none) + which(«new Kind(1)»); }`,
    general: `"text"`,
    sign: (text) => text.includes("ref.eq") && !text.includes("__js_strict_eq"),
  },
  "the test of a pattern": {
    name: "isWord",
    program: `var word = /^(?:if|in|do)$/; «»function isWord(text) { return word.test(text); }
      function test() { return [isWord("if"), isWord("x"), isWord("in"), kinds.a.at].join(); }`,
    general: `word.exec = function () { return {}; };`,
    sign: (text) => text.includes("plain-regexp-test"),
  },
};

describe("#9698 the short code of", { timeout: 60_000 }, () => {
  it.each(Object.entries(CASES))("%s", async (_, { name, program, general, sign }) => {
    const signOf = async (source: string): Promise<boolean> => {
      const { answer, text } = await answerAndCallsOf(source, name);
      expect(answer).toBe(engineAnswerOf(source));
      return sign(text);
    };
    const [before, short, after] = `${KINDS}\n${program}`.split(/[«»]/) as [string, string, string];
    expect(await signOf(before + short + after)).toBe(true);
    expect(await signOf(before + general + after)).toBe(false);
  });
});

/** The script's variable `shelf` is a property of the global object, so that an entry of the property table holds it. */
const HELD_BY_AN_ENTRY = `var names = [];
names.push(first);
function first() { return "first"; }
var shelf = {
  global: globalThis,
  copy: function () { var made = { a: shelf.a, b: shelf.b, c: shelf.c, d: shelf.d, e: shelf.e }; return made; },
};
if (shelf.a) names.push(shelf.b);
function Failure(message) { this.message = message; }
Failure.prototype.toString = function () { return "Failure: " + this.message; };
function each(values) { return values.forEach(function (value, index) { var one = names[value][index]; }); }
if (Object.keys(shelf.copy()).join() !== "a,b,c,d,e") throw new Failure("copy");`;

describe("#9698 the entries that a struct keeps", { timeout: 60_000 }, () => {
  it.each(BACKENDS)("are kept in classes of the program alone, on %s", async (backend) => {
    runs((await compiled(HELD_BY_AN_ENTRY, backend)).binary);
  });
});
