// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10944: each list, tree or box of a program's own classes keeps what its maker puts into it. */
import { describe, expect, it } from "vitest";
import { agrees, answerAndCallsOf, engineAnswerOf, programOf } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** What the lists, trees and boxes of each program hold. */
const HELD = `
class Point { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
class Name { constructor(text) { this.text = text; } }`;

const LIST = `
class List {
  constructor(size) { this.items = new Array(size === undefined ? 4 : size); this.first = 0; this.end = 0; }
  static of(one) { const list = new List(1); list.add(one); return list; }
  at(i) { return i < this.items.length ? this.items[i] : null; }
  add(one) {
    if (this.end >= this.items.length) { const more = new Array(2 * this.items.length); for (let i = 0; i < this.items.length; i++) more[i] = this.items[i]; this.items = more; }
    this.items[this.end] = one; this.end++;
  }
  each(f) { for (let i = this.first; i < this.end; i++) f(this.items[i]); }
  size() { return this.end - this.first; }
}`;

const TREE = `
class Node { constructor(key, value) { this.key = key; this.value = value; this.left = null; this.right = null; } }
class Tree {
  constructor() { this.root = null; this.count = 0; }
  put(key, value) {
    const made = new Node(key, value); this.count++;
    if (this.root === null) { this.root = made; return; }
    let node = this.root;
    for (;;) {
      if (key < node.key) { if (node.left === null) { node.left = made; return; } node = node.left; }
      else { if (node.right === null) { node.right = made; return; } node = node.right; }
    }
  }
  get(key) { let node = this.root; while (node !== null && node.key !== key) node = key < node.key ? node.left : node.right; return node === null ? null : node.value; }
  lowest() { return lowestOf(this.root).value; }
}
function lowestOf(node) { while (node.left !== null) node = node.left; return node; }`;

/** `use` knows the kinds of what it reads. It runs in `test`, as the compiler runs the code before that itself. */
const KNOWN: readonly (readonly [what: string, code: string])[] = [
  [
    "a list of each kind",
    `${LIST} const points = new List(), names = new List(), numbers = new List(2);
    for (let i = 0; i < 9; i++) { points.add(new Point(i, 1)); names.add(new Name("n" + i)); numbers.add(i * 2); }
    function use(i) { const p = points.at(i), n = names.at(i); return p.x + p.y + n.text.length + numbers.at(i); }
    function test() { return [use(0), use(8)].join(); }`,
  ],
  [
    "trees with nodes of a class of their own, and a function that helps",
    `${TREE} const points = new Tree(), names = new Tree();
    for (const k of [4, 2, 7, 1, 9]) { points.put(k, new Point(k, k)); names.put("k" + k, new Name("v" + k)); }
    function use(k) { return points.get(k).x + names.get("k" + k).text.length + points.lowest().y + names.lowest().text.length; }
    function test() { return [use(7), use(1), points.get(5), names.count].join(); }`,
  ],
  [
    "a field that the class makes with each instance",
    `class Stack { items = []; push(one) { this.items.push(one); return this; } top() { return this.items[this.items.length - 1]; } }
    const points = new Stack(), names = new Stack(); points.push(new Point(1, 2)).push(new Point(3, 4)); names.push(new Name("abc"));
    function use() { return points.top().x + names.top().text.length; } function test() { return String(use()); }`,
  ],
  [
    "boxes in the fields of another class",
    `class Box { constructor(held) { this.held = held; } get() { return this.held; } swap(held) { const old = this.held; this.held = held; return old; } }
    class Both { constructor(i) { this.point = new Box(new Point(i, i + 1)); this.name = new Box(new Name("n" + i)); } }
    const both = new Both(3);
    function use(i) { return both.point.swap(new Point(i, 0)).y + both.name.get().text.length; } function test() { return [use(1), use(2)].join(); }`,
  ],
  [
    "a child of a list",
    `${LIST} class Ordered extends List { last() { return this.at(this.end - 1); } }
    const points = new Ordered(), names = new Ordered(), plain = new List(); points.add(new Point(5, 6)); names.add(new Name("xy")); plain.add(true);
    function use() { return points.last().y + names.last().text.length; } function test() { return [use(), plain.at(0)].join(); }`,
  ],
];

/** A list whose maker, or whose user, does something else with it. */
const AGREE: readonly (readonly [what: string, code: string])[] = [
  [
    "one list for everything",
    `const list = new List(); list.add(new Point(1, 2)); list.add(new Name("a")); list.add(3); see(list.at(0).x); see(list.at(1).text); see(list.at(2)); see(list.at(3));`,
  ],
  [
    "lists that a static method makes",
    `const points = List.of(new Point(1, 2)), names = List.of(new Name("a")); see(points.at(0).x); see(names.at(0).text); see(List.of(4).at(0));`,
  ],
  [
    "a list that holds lists, and itself",
    `const outer = new List(), inner = new List(); inner.add(1); outer.add(inner); outer.add(outer); see(outer.at(0).at(0)); see(outer.at(1).at(0).at(0)); inner.add("x"); see(outer.at(0).at(1));`,
  ],
  [
    "lists made in a loop, chosen later",
    `const all = []; for (let i = 0; i < 3; i++) { const l = new List(); l.add(i === 1 ? "one" : i); all.push(l); } see(all.map((l) => l.at(0)).join("|"));`,
  ],
  [
    "a method on another list",
    `const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); see(points.at.call(names, 0).text); const at = points.at.bind(names); see(at(0).text); points.add.call(names, 7); see(names.at(1)); see(points.size());`,
  ],
  [
    "a method as a value",
    `const names = new List(), numbers = new List(); ["a", "b"].forEach(names.add, names); [1, 2].forEach((n) => numbers.add(n)); let sum = 0; numbers.each((n) => { sum += n; }); see(sum); let text = ""; names.each((n) => { text += n; }); see(text);`,
  ],
  [
    "a field that another list's field replaces",
    `const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); points.items = names.items; see(points.at(0).text); names.items[0] = 5; see(points.at(0));`,
  ],
  [
    "what `Object.assign` copies",
    `const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); Object.assign(points, names); see(points.at(0).text); see(names.at(0).text);`,
  ],
  [
    "a method that changes",
    `const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); see(names.at(0).text); List.prototype.at = function (i) { return [this.items[i], i]; }; see(points.at(0)[0].x); see(names.at(0)[0].text);`,
  ],
  [
    "a constructor as a value",
    `const made = new List(); made.add(1); const other = new made.constructor(2); other.add("x"); see(made.at(0)); see(other.at(0)); const third = Reflect.construct(List, [1]); third.add(null); see(third.at(0));`,
  ],
  [
    "a list that its own method makes",
    `List.prototype.map = function (f) { const list = new List(); this.each((one) => list.add(f(one))); return list; }; const points = new List(); points.add(new Point(1, 2)); const texts = points.map((p) => "t" + p.x); see(texts.at(0)); see(texts.map((t) => t.length).at(0)); see(points.map((p) => p).at(0).y);`,
  ],
  [
    "an unknown key",
    `const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); for (const key of ["first", "end"]) { points[key] = "s"; } see(points.first + points.end); see(names.end);`,
  ],
  [
    "an accessor and a private field",
    `class Cell { #held; constructor(v) { this.#held = v; } get v() { return this.#held; } set v(x) { this.#held = x; } } const a = new Cell(1), b = new Cell("b"); see(a.v + 1); see(b.v + 1); b.v = new Point(1, 1); see(b.v.x); a.v = undefined; see(a.v);`,
  ],
  [
    "a generator",
    `List.prototype.values = function* () { for (let i = this.first; i < this.end; i++) yield this.items[i]; }; const points = new List(), names = new List(); points.add(new Point(1, 2)); names.add(new Name("z")); for (const p of points.values()) see(p.x); for (const n of names.values()) see(n.text);`,
  ],
  [
    "recursion between two lists",
    `function fill(list, other, n) { if (n === 0) return; list.add(n); other.add("s" + n); fill(other, list, n - 1); } const a = new List(), b = new List(); fill(a, b, 5); a.each(see); b.each(see);`,
  ],
  [
    "a closure of a method that other code calls",
    `class Cell { constructor(v) { this.v = v; } get() { return this.v; } adder() { return (n) => { let w = this.v; w = w + n; return w; }; } } class More extends Cell { more() { return this.get(); } } function adderOf(cell) { return cell.adder(); } const cells = [new Cell("x"), new More(1)]; const add = adderOf(cells[out.length]); see(add(3)); see(adderOf(cells[out.length])(4)); see(new Cell(5).get() + 1); see(new Cell("t").get() + 1);`,
  ],
  [
    "two classes that make each other",
    `class Odd { constructor(v) { this.v = v; } other(w) { return new Even(w); } } class Even { constructor(v) { this.v = v; } other(w) { return new Odd(w); } } let a = new Odd(1), b = new Even("q"), c = new Odd("k"); for (let i = 0; i < 3; i++) { a = a.other(i); b = b.other("s" + i); } see(a.v + 1); see(b.v + 1); see(c.v + 1); see(a.other("d").v + 1); see(b.other(7).v + 1);`,
  ],
];

/** What `use` calls where it has to ask a value for its kind first. */
const QUESTION = "$__typeof_number";

describe("#10944 classes that hold others", () => {
  it.each(KNOWN)("knows what it takes out: %s", TIMEOUT, async (_, code) => {
    const program = HELD + code;
    const { answer, text } = await answerAndCallsOf(program, "use");
    expect(answer).toBe(engineAnswerOf(program));
    expect(text).not.toContain("unreachable");
    expect(text).not.toContain(QUESTION);
  });

  it.each(AGREE)("answers like V8: %s", TIMEOUT, (_, code) => agrees(programOf(HELD + LIST + code)));
});
