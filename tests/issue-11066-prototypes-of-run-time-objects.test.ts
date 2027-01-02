// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11066: an object that a text makes at run time inherits what the program has put into the built-in prototypes. */
import { expect, it } from "vitest";
import { exportsInNode, exportsOf } from "./helpers/answers-as-node.js";
import { compileApart } from "./helpers/child-compile.js";

const PROGRAM = `
  const answer = (run) => { try { return String(run()); } catch (error) { return "throws " + error; } };
  let made;
  /** Chai's \`should\`: a getter, and a setter that gives the object a property of its own. */
  const addShould = () => Object.defineProperty(Object.prototype, "should", {
    __proto__: null,
    get() { return "should " + (this === made.list); },
    set(value) { Object.defineProperty(this, "should", { __proto__: null, value, enumerable: true }); },
    configurable: true,
  });
  addShould();
  let reads = 0;
  Object.defineProperty(Object.prototype, "counted", { get() { reads++; return undefined; } });
  // What both sides use themselves. Each keeps its own.
  const { toString } = Object.prototype;
  Object.prototype.toString = function () { return toString.call(this); };
  Array.prototype.map = ((map) => function (each) { return map.call(this, each); })(Array.prototype.map);
  Object.prototype.get = () => "got";
  export function run(text) {
    made = new Function(text)();
    Array.prototype.last = function () { return this[this.length - 1]; };
    Map.prototype.twice = function () { return this.size * 2; };
    Function.prototype.label = "a function";
    Error.prototype.hint = () => "hint";
    Object.prototype.nothing = undefined;
    Object.prototype.noValue = null;
    const { list, map, error, twice, own, bare, trap, once } = made;
    const answers = [
      () => [list.should, map.should, error.should, twice.should, own.should],
      () => ["should" in list, "last" in list, "last" in map, "should" in bare, bare.should],
      () => [list.last(), list.map((n) => n + 1), list.length, list.toString()],
      () => [map.twice(), map.get(1), map.has(2), map.size],
      () => [twice.label, twice(4), twice.call(null, 5), twice.length],
      () => [error.hint(), error.message, error.name, error instanceof TypeError],
      () => [own.last, own.hint, own.sort(), own.missing],
      () => { list.should = 5; return [list.should, Object.keys(list)]; },
      () => [trap.last(), "last" in trap, Object.keys(Object.assign(trap, { last: 1 }))],
      () => [list.nothing, "nothing" in list, list.noValue === null],
      () => { reads = 0; return [list.counted, own.counted, reads]; },
      () => [once.counted, once.reads, list.get()],
      () => { delete Object.prototype.should; return [map.should, "should" in map]; },
    ].map(answer).join("\\n");
    addShould();
    return answers;
  }
  export const inside = (text) => answer(() => new Function(text)());`;

const TEXT = `return {
  list: [3, 1, 2], map: new Map([[1, "one"]]), error: new TypeError("wrong"), twice: (n) => n * 2,
  own: new (class { last = undefined; get hint() { return "own"; } sort() { return "own sort"; } })(),
  bare: Object.create(null),
  once: { reads: 0, get counted() { this.reads++; return undefined; } },
  trap: new Proxy({}, { get: (_, key) => () => "trap " + String(key), has: () => false, set: (target, key, value) => Reflect.set(target, "_" + key, value) }),
}`;

/** What the text finds in its own objects. */
const INSIDE =
  'return { toString: () => [[5].last(), [3, 1].sort(), {}.should, "should" in {}, new TypeError("a").hint(), Object.prototype.toString.call(new Date(0)), (function () { return 1; }).toString()] }';

it.each(["standalone", "linear"] as const)("answers as Node (%s)", { timeout: 180_000 }, async (target) => {
  const compiled = await exportsOf(
    await compileApart(PROGRAM, { fileName: "entry.js", prefer: "quick-build", target }),
  );
  const inNode = exportsInNode(PROGRAM);
  expect((compiled.run!(TEXT) as string).split("\n")).toEqual((inNode.run!(TEXT) as string).split("\n"));
  expect(compiled.inside!(INSIDE)).toEqual(inNode.inside!(INSIDE));
});
