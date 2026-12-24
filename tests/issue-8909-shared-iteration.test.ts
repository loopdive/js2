// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8909 — a program's spreads share one iteration function, and a consumer of an iterable holds one loop per family of
// iterators: every way to an iterator gives node's values, order and closing, and a further spread stays small.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const HEAD = `var out = ""; function add(v) { out += String(v) + "|"; }
function name(f) { try { return f(); } catch (e) { return e.name || e; } }
function join(...rest) { return rest.length + ":" + rest.join(); }
function closing(limit) {
  var n = 0;
  return { [Symbol.iterator]() { return {
    next() { add("next"); return { done: n === limit, value: n++ }; }, return() { add("return"); return {}; } }; } };
}
`;
const agrees = async (body: string) => {
  await yieldToRpc();
  await agreesWithNode(HEAD + body, true, runnerOptions(), freshRealmOut);
};
const TIMEOUT = 60_000;

it(
  "spreads every kind of iterable in literals, calls and constructions",
  async () => {
    await agrees(`
function* g() { yield 1; yield 2; }
class Kept { constructor(...rest) { this.rest = join(...rest); } }
var list = [1, , 3], sources = [list, "a\\u{1F600}b", new Set([4, 5]), new Map([[6, 7]]), g(), new Uint8Array(2),
  list.entries(), closing(2), (function () { return arguments; })(8, 9), [], new String("xy")];
for (var i = 0; i < sources.length; i++) {
  if (i === 4 || i === 6) { add([0, ...sources[i], , 10].length); continue; }
  add(join(...[0, ...sources[i], 10]));
  if (i !== 7) { add(join(0, ...sources[i], ...sources[i])); add(new Kept(...sources[i], 1).rest); }
}`);
  },
  TIMEOUT,
);

it(
  "evaluates an element after the iterator before it is exhausted, and throws what the iteration throws",
  async () => {
    await agrees(`
var grown = [1, 2];
add([...grown, grown.push(3), ...grown].join());
add([...closing(1), add("then"), ...closing(0)].length);
[undefined, null, 5, {}, { [Symbol.iterator]: 1 }, { [Symbol.iterator]() { return 1; } }].forEach(function (value) {
  add(name(function () { return [...value]; })); add(name(function () { return join(...value); }));
  add(name(function () { return new Set(value).size; }));
});
add(name(function () { return [...{ [Symbol.iterator]() { return { next() { throw "stop"; } }; } }]; }));
Array.prototype[Symbol.iterator] = function* () { yield "replaced"; };
add([...[1, 2]].join()); add(join(...[1, 2]));`);
  },
  TIMEOUT,
);

it(
  "closes the iterator of a consumer whose step throws",
  async () => {
    await agrees(`
add(name(function () { return new Map(closing(3)); }));
add(name(function () { return Object.fromEntries(closing(3)); }));
var plain = Set.prototype.add; Set.prototype.add = function () { throw "add"; };
add(name(function () { return new Set(closing(3)); })); add(name(function () { return new Set([1]); }));
Set.prototype.add = plain; add(new Set(closing(3)).size); add(new Set("hello").size);`);
  },
  TIMEOUT,
);

it(
  "writes a further spread as a call",
  async () => {
    const size = async (body: string) => {
      await yieldToRpc();
      const result = await compile(`function join(...rest) { return rest; } var list = [1];${body}`, runnerOptions());
      expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
      return result.binary.length;
    };
    const one = "join(...list);";
    expect((await size(one.repeat(11))) - (await size(one))).toBeLessThan(10 * 200);
  },
  TIMEOUT,
);
