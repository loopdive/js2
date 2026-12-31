// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9698: what a parser written as acorn does between its structs: accessors, `f.call(…)`, tables of classes and patterns. */
import { describe, expect, it } from "vitest";
import { check, engineAnswerOf, hadArrays, REPORT, run } from "./helpers/sealed-programs.js";

const both = async (source: string, sealed: readonly string[]): Promise<void> => {
  await check(source, sealed);
  expect((await run(source, "real", { target: "linear" })).answer).toBe(engineAnswerOf(source));
};

const READER = `${REPORT}
var Reader = function Reader(text) { this.text = text; this.at = 0; this.marks = [1]; };
Reader.prototype.step = function (by) { this.at += by; return this.marks[this.marks.length - 1]; };
function read(text) { var r = new Reader(text); r.step(2); return r; }`;

/** Gives the same method through a getter that reports each read. */
const getterOf = (holder: string, name: string): string =>
  `var original = ${holder}.${name}; Object.defineProperty(${holder}, "${name}", { get: function () { out.push("got"); return original; } });`;

describe("#9698 accessors that stand on a prototype from the start", { timeout: 60_000 }, () => {
  const USE = `function test() { var r = read("abcd"); t(function () { return r.rest; }); t(function () { r.rest = "xy"; return r.text + r.at; });
    t(function () { return r.first; }); return out.join(); }`;
  const accessors = `{ rest: { get: function () { return this.text.slice(this.at); }, set: function (v) { this.text = v; this.at = 0; }, configurable: true }, first: { get: function () { return this.text.charAt(0); }, configurable: true } }`;

  it.each([
    ["defineProperties", `Object.defineProperties(Reader.prototype, ${accessors});`],
    ["a table", `var table = ${accessors}; Object.defineProperties(Reader.prototype, table);`],
    [
      "a table that grows",
      `var table = { rest: { configurable: true }, first: { configurable: true } };
       table.rest.get = function () { return this.text.slice(this.at); }; table.rest.set = function (v) { this.text = v; this.at = 0; };
       table.first.get = function () { return this.text.charAt(0); }; Object.defineProperties(Reader.prototype, table);`,
    ],
    [
      "defineProperty",
      `var each = ${accessors}; Object.defineProperty(Reader.prototype, "rest", each.rest); Object.defineProperty(Reader.prototype, "first", each.first);`,
    ],
  ])("keep the instances structs: %s", (_, define) => check(`${READER}\n${define}\n${USE}`, ["Reader"]));

  it.each([
    ["behind the first instance", `var early = read("q"); Object.defineProperties(Reader.prototype, ${accessors});`],
    ["in a condition", `if (out.length === 0) Object.defineProperties(Reader.prototype, ${accessors});`],
    [
      "twice",
      `Object.defineProperties(Reader.prototype, ${accessors}); Object.defineProperty(Reader.prototype, "first", { get: function () { return 9; } });`,
    ],
    [
      "in a function that runs later",
      `function late() { Object.defineProperties(Reader.prototype, ${accessors}); } out.push(read("k").first); late();`,
    ],
    ["and go", `Object.defineProperties(Reader.prototype, ${accessors}); delete Reader.prototype.first;`],
  ])("answer as in the JS engine %s", async (_, define) => {
    const source = `${READER}\n${define}\n${USE}`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});

describe("#9698 calls that give `this`", { timeout: 60_000 }, () => {
  const CALLS = `${READER}
var parts = { parse: undefined };
function Rule(update) { this.update = update; this.count = 0; }
var rules = [new Rule(function (by) { this.step(by); return "one" + this.at; }), new Rule(null), new Rule(function () { return this === undefined ? "none" : typeof this; })];
rules[1].update = rules[0].update;
function test() {
  var r = read("abcd");
  for (var i = 0; i < rules.length; i++) (function (rule) {
    t(function () { return rule.update.call(r, 1); });
    t(function () { return rule.update.call(null, 1); });
    t(function () { return rule.update.call("text", i, out.push("later")); });
    t(function () { return rule.update.call(); });
  })(rules[i]);
  t(function () { return parts.parse.call(r, out.push("not run?")); });
  return out.join() + r.at;
}`;

  it("run the function of the program", () => both(CALLS, ["Reader", "Rule"]));

  it.each([
    ["another call", `Function.prototype.call = function (self, by) { return "own" + by; };`],
    ["a call of one function", `rules[0].update.call = function () { return "its own"; };`],
    ["a function of the language", `rules[1].update = Array.prototype.join;`],
    ["a getter of call", getterOf("Function.prototype", "call")],
    ["a call without a prototype", `Object.setPrototypeOf(rules[0].update, null);`],
  ])("run what else stands there: %s", async (_, change) => {
    const source = CALLS.replace("function test() {", `${change}\nfunction test() {`);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});

describe("#9698 a value that is one of several instances", { timeout: 60_000 }, () => {
  const KINDS = `${READER}
function Kind(label) { this.label = label; this.binds = false; }
var kinds = { name: new Kind("name"), num: new Kind("num"), end: new Kind("end"), none: undefined };`;

  it("finds its case", () =>
    both(
      `${KINDS}
function which(kind) { switch (kind) { case kinds.name: return "a"; case kinds.num: kind.binds = true; case kinds.end: return "b" + kind.binds; case undefined: return "u"; default: return "d"; } }
function test() { return [which(kinds.name), which(kinds.num), which(kinds.end), which(kinds.none), which(new Kind("name")), which(null)].join(); }`,
      ["Kind"],
    ));

  const STACK = `${KINDS}
function Stack() { this.kinds = [kinds.name]; }
Stack.prototype.top = function () { return this.kinds[this.kinds.length - 1]; };
Stack.prototype.under = function () { return this.kinds[this.kinds.length - 2]; };
function test() {
  var s = new Stack(); t(function () { return s.top().label; }); t(function () { return s.under() === undefined; });
  s.kinds.push(kinds.num); t(function () { return s.under().label + s.top().label; });
  s.kinds.pop(); s.kinds.pop(); t(function () { return s.top() === undefined; }); t(function () { return s.top().label; });`;

  it("is the last of its list", async () => {
    await both(`${STACK} return out.join(); }`, ["Kind", "Stack"]);
    expect(hadArrays()).toBe(true);
  });

  it("is the last of a list with holes", () =>
    both(
      `${STACK}
  s.kinds[2] = kinds.end; t(function () { return s.top().label + s.under(); });
  s.kinds.length = 5; t(function () { return s.top(); });
  var at = 0, lists = [[1, 2, 3], [4]]; t(function () { return lists[at++][lists[at].length - 1]; });
  return out.join();
}`,
      ["Stack"],
    ));
});

describe("#9698 a pattern of the program", { timeout: 60_000 }, () => {
  const WORDS = `${REPORT}
var word = /^(?:if|in|do)$/, every = /a/g;
function test() { var all = ["if", "x", "in", 5, null, undefined, "", "do\\n"]; for (var i = 0; i < all.length; i++) t(function () { return word.test(all[i]); });
  t(function () { return word.test(); }); for (var j = 0; j < 4; j++) t(function () { return every.test("banana") + "" + every.lastIndex; });
  t(function () { return word.test({ toString: function () { return "in"; } }); }); return out.join(); }`;
  it.each([
    ["is asked directly", ``],
    ["has another exec", `word.exec = function () { return {}; };`],
    ["has another test", `RegExp.prototype.test = function () { return "own"; };`],
    [
      "starts elsewhere",
      `every.lastIndex = 3; word.lastIndex = { valueOf: function () { out.push("asked"); return 0; } };`,
    ],
    ["has a getter for test", getterOf("RegExp.prototype", "test")],
    ["has a getter for exec", getterOf("RegExp.prototype", "exec")],
    ["cannot move", `Object.defineProperty(every, "lastIndex", { value: 1, writable: false });`],
  ])("%s", async (_, change) => {
    const source = WORDS.replace("function test() {", `${change}\nfunction test() {`);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
