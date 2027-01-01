// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10943: a class whose `new` runs no code of its own has structs as well: its methods store the fields later. */
import { describe, expect, it } from "vitest";
import { agrees, answerAndTextOf, check, programOf } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

const NODE = `
class Node {
  init(value) { this.parent = this; this.value = value; this.loop = null; }
  find() { let node = this; while (node !== node.parent) node = node.parent; return node; }
  union(other) { this.parent = other; }
}`;

const PROGRAMS: readonly (readonly [what: string, sealed: readonly string[], code: string])[] = [
  [
    "fields that a method stores first",
    ["Node"],
    `${NODE} const nodes = []; for (let i = 0; i < 4; i++) { const n = new Node(); n.init(i); nodes.push(n); }
    nodes[0].union(nodes[1]); nodes[1].union(nodes[3]); see(nodes[0].find().value); see(nodes[2].find().value); see(nodes[3].loop);`,
  ],
  [
    "a read before the method ran",
    ["Node"],
    `${NODE} const n = new Node(); see(n.value); see(n.parent); see(n.loop === undefined); n.init(5); see(n.value); see(n.parent === n);`,
  ],
  [
    "a child without code of a class without code",
    ["Deep", "Node"],
    `${NODE} class Deep extends Node { twice() { return 2 * this.value; } }
    const d = new Deep(7); see(d.value); d.init(4); see(d.twice()); see(d instanceof Node); const n = new Node(); n.init(1); see(n instanceof Deep);`,
  ],
  [
    "a child with a constructor, and its own child without",
    ["Last", "Node", "With"],
    `${NODE} class With extends Node { constructor(key) { super(key, key); this.key = key; } } class Last extends With { init(v) { super.init(v + this.key); } }
    const w = new With("w"); see(w.value); w.init(3); see(w.key + w.value); const l = new Last("l"); l.init("x"); see(l.value); see(l.find() === l); new Node().init(0);`,
  ],
  [
    "a child without code of a class with a constructor",
    ["Base", "Child"],
    `class Base { constructor(x, y) { this.x = x; this.y = y; } sum() { return this.x + this.y; } } class Child extends Base { more() { return this.sum() + 1; } }
    see(new Child(2, 3).more()); see(new Base(1, 1).sum()); see(new Child().y);`,
  ],
  [
    "a child with fields only",
    ["Child", "Node"],
    `${NODE} class Child extends Node { count = 3; next() { return ++this.count; } } const c = new Child(); c.init(1); see(c.next() + c.value); new Node().init(2);`,
  ],
  [
    "accessors and statics",
    ["Box"],
    `class Box { static made = 0; static of(v) { Box.made++; const b = new Box(); b.content = v; return b; } set content(v) { this.held = v; } get content() { return this.held * 2; } }
    see(Box.of(4).content); see(Box.of(5).content); see(Box.made);`,
  ],
  [
    "a class expression with a name of its own",
    ["Own"],
    `var A = class Own { set(x) { this.x = x; return this; } other() { return new Own().set(this.x + 1); } }; see(new A().set(1).other().other().x);`,
  ],
  [
    "a private method",
    ["Hidden"],
    `class Hidden { #add(x) { this.sum = (this.sum || 0) + x; return this; } add(x) { return this.#add(x); } }
    see(new Hidden().add(2).add(3).sum);`,
  ],
];

/** What `new` does although it runs none of the class's code. */
const EFFECTS: readonly (readonly [what: string, code: string])[] = [
  [
    "the arguments run, in their order",
    `class Node { init() { this.x = 1; } } const note = (v) => { see(v); return v; }; const n = new Node(note("a"), note("b")); n.init(); see(n.x);`,
  ],
  [
    "`new` before the class throws",
    `try { new Node(); } catch (e) { see(e instanceof ReferenceError); } class Node { init() { this.x = 1; } } const n = new Node(); n.init(); see(n.x);`,
  ],
  [
    "`new` of a name that holds the class later throws",
    `var A; try { new A(); } catch (e) { see(e instanceof TypeError); } A = class { init() { this.x = 2; return this; } }; see(new A().init().x);`,
  ],
  [
    "`extends null` throws",
    `class A extends null { m() { return 1; } } try { new A(); see("no"); } catch (e) { see(e instanceof TypeError); }`,
  ],
  [
    "a method that the instance gets later, and a field that is deleted",
    `class Node { init() { this.x = 1; } } const n = new Node(); n.init(); n.go = function () { return this.x; }; see(n.go()); delete n.x; see(n.go()); see("x" in n);`,
  ],
  [
    "`new.target` in the parent's constructor",
    `class Base { constructor() { this.made = new.target.name; } } class Child extends Base { } see(new Child().made); see(new Base().made);`,
  ],
  [
    "a parent that gives another object",
    `class Base { constructor(o) { if (o) return o; this.own = 1; } } class Child extends Base { m() { return 2; } } see(new Child().m()); see(typeof new Child({ a: 1 }).m); see(new Child({ a: 3 }).a);`,
  ],
  [
    "a child of a built-in class",
    `class Failure extends Error { tell() { return this.message + "!"; } } see(new Failure("x").tell()); class List extends Array { last() { return this[this.length - 1]; } } see(new List(1, 2, 5).last());`,
  ],
  [
    "keys, `in` and private names before and after the method ran",
    `class Node { #own() { return 1; } init() { this.x = this.#own(); this.y = null; } has(o) { return #own in o; } } const n = new Node(); see(Object.keys(n).length); see("x" in n); n.init(); see(Object.keys(n).join("+")); see("x" in n); see(JSON.stringify(n)); see(n.has(n)); see(n.has({}));`,
  ],
  [
    "a prototype that gets a method later",
    `class Node { init() { this.x = 3; } } const n = new Node(); n.init(); Node.prototype.late = function () { return this.x + 1; }; see(n.late()); see(new Node().late());`,
  ],
  [
    "a class as an accessor, which throws",
    `class Node { init() { this.x = 1; return this; } } Object.defineProperty(Node.prototype, "got", { get: class { f = 1; } });
    try { new Node().init().got; see("no"); } catch (e) { see(e.name); }
    class Made { constructor() { this.y = 1; } } Object.defineProperty(Made.prototype, "put", { set: class { f = 1; } });
    try { new Made().put = 1; see("no"); } catch (e) { see(e.name); }`,
  ],
  [
    "`Reflect.construct` with another target",
    `class A { a() { return "a"; } } class B { b() { return "b"; } } const o = Reflect.construct(A, [], B); see(o.b()); see(o instanceof A); see(new A().a() + new B().b());`,
  ],
];

describe("#10943 a class without a constructor and without fields", TIMEOUT, () => {
  it.each(PROGRAMS)("has structs: %s", async (_, sealed, code) => {
    await check(programOf(code), sealed);
    await agrees(programOf(code));
  });

  it.each(EFFECTS)("does what `new` does: %s", async (_, code) => agrees(programOf(code)));

  it("is made without a call", async () => {
    const { answer, text } = await answerAndTextOf(
      `${NODE} function make(v) { const n = new Node(); n.init(v); return n; } function test() { let sum = 0; for (let i = 0; i < 5; i++) sum += make(i).find().value; return sum; }`,
      "make",
    );
    expect(answer).toBe("10");
    expect(text).toContain("struct.new");
    expect(text).not.toContain("call_ref");
  });
});
