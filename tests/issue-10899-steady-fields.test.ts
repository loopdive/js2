// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10899: a field that only a constructor fills has one value, and small functions over lists are copied into loops. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { isLoop } from "../src/ir/core/node-questions.js";
import { forEachInstrDeep } from "../src/ir/core/nodes.js";
import * as hoisting from "../src/ir/passes/hoist-invariants.js";
import * as steady from "../src/ir/passes/steady-fields.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };

/** The fields whose reads are marked, and the functions that each function calls once small ones are copied. */
const found = {
  steady: new Set<string>(),
  other: new Set<string>(),
  calls: new Map<string, readonly string[]>(),
  /** The fields that loops still read, when what stays the same has left them. */
  inLoops: new Set<string>(),
};
const { steadyFields } = steady;
vi.spyOn(steady, "steadyFields").mockImplementation((functions) => {
  const marked = steadyFields(functions);
  for (const fn of marked) {
    const contents = functionContents(fn);
    for (const { fieldName, isSteady } of contents.ofKind("class.get"))
      (isSteady ? found.steady : found.other).add(fieldName);
    found.calls.set(
      fn.name,
      contents.ofKind("call").map(({ target }) => target.name),
    );
  }
  return marked;
});

const { hoistInvariants } = hoisting;
vi.spyOn(hoisting, "hoistInvariants").mockImplementation((...args) => {
  const fn = hoistInvariants(...args);
  for (const { instrs } of fn.blocks)
    for (const root of instrs)
      forEachInstrDeep(root, (loop) => {
        if (!isLoop(loop)) return;
        forEachInstrDeep(loop, (each) => void (each.kind === "class.get" && found.inLoops.add(each.fieldName)));
      });
  return fn;
});

beforeEach(() => {
  for (const each of Object.values(found)) each.clear();
});

async function answersAsEngine(source: string): Promise<void> {
  expect((await run(source)).answer).toBe(engineAnswerOf(source));
}

/** A program whose objects of `C` get their field `x` in `making`, and that reads it around `between`. */
const program = (making: string, between = "", before = "") => `
  var log = [], kept = null, all = [];
  ${before}
  function note(v) { log.push(typeof v === "object" && v !== null ? "object" : String(v)); return v; }
  function C(v) { ${making} }
  C.prototype.sum = function (n) {
    var s = 0;
    for (var i = 0; i < n; i++) { s += this.x.v; ${between} }
    return s;
  };
  function D(v) { this.v = v; }
  function test() {
    all.push(new C(new D(3)), new C(new D(4)));
    var a = all[0], b = all[1];
    return [a.sum(3), b.sum(2), a.x.v, a.x === b.x, log.join()].join(";");
  }`;

describe("#10899 fields that nothing writes later", TIMEOUT, () => {
  it.each([
    ["the first statement of the constructor", "this.x = v;"],
    ["behind statements without the object", "var w = note(v); note(1); this.x = w;"],
    ["with other fields", "this.a = 1; this.x = v; this.b = 2;"],
    ["with a value that throws for others", "if (v === null) throw new Error('none'); this.x = v;"],
  ])("knows one that is filled: %s", async (_, making) => {
    await answersAsEngine(program(making));
    expect([...found.steady]).toContain(".x");
  });

  it.each([
    ["a method", "this.x = v;", "if (i === 1) this.x = new D(10);", ""],
    ["another function", "this.x = v;", "if (i === 1) change(this);", "function change(o) { o.x = new D(20); }"],
    ["the constructor again", "this.x = v; this.x = new D(v.v + 1);", "", ""],
    ["a constructor that reads it first", "note(this.x); this.x = v;", "", ""],
    ["a constructor that hands the object out first", "kept = this; note(kept.x); this.x = v;", "", ""],
    ["one way of two in the constructor", "if (v.v > 3) this.x = v; else this.x = new D(7);", "", ""],
  ])("does not take one that %s writes", async (_, making, between, before) => {
    await answersAsEngine(program(making, between, before));
    expect([...found.steady]).not.toContain(".x");
    expect([...found.other]).toContain(".x");
  });

  it("keeps the order of what a constructor does", async () => {
    await answersAsEngine(`
      var log = [];
      function f(k) { log.push(k); if (k === "bad") throw new Error("bad"); return { k: k }; }
      function C(k) { this.a = f(k + 1); this.b = f(k); this.c = f("c"); }
      function get(c) { return c.a.k + c.b.k + c.c.k; }
      function test() {
        var out = [get(new C("x"))];
        try { out.push(get(new C("bad"))); } catch (e) { out.push(e.message); }
        return out.join() + ";" + log.join();
      }`);
  });

  it("tells fields of a parent from those of its children", async () => {
    await answersAsEngine(`
      class A { constructor(x) { this.x = { v: x }; this.n = 0; } total() { var s = 0; for (var i = 0; i < 3; i++) { this.n++; s += this.x.v; } return s; } }
      class B extends A { constructor(x) { super(x + 1); this.y = { v: x }; } total() { return super.total() + this.y.v + this.n; } }
      class E extends A { constructor(x) { super(x); this.x = { v: 100 }; } }
      function test() { return [new A(1), new B(2), new E(3)].map(function (o) { return o.total() + ":" + o.x.v; }).join(); }`);
  });

  it("links objects in a ring", async () => {
    await answersAsEngine(`
      function N(next) { this.next = next; this.self = this; this.k = next ? next.k + 1 : 0; }
      function test() {
        var n = new N(new N(null)), s = "";
        for (var o = n; o; o = o.next) s += o.k + (o.self === o) + (o.self.next === o.next);
        return s;
      }`);
  });
});

describe("#10899 small functions over lists", TIMEOUT, () => {
  const LISTS = `
    function List() { this.items = new Array(); }
    List.prototype.at = function (i) { return this.items[i]; };
    List.prototype.add = function (v) { this.items.push(v); };
    List.prototype.removeFirst = function () { return this.items.pop(); };
    List.prototype.remove = function (v) {
      var i = 0, skipped = 0;
      for (i = 0; i < this.items.length; i++) {
        var value = this.items[i];
        if (value != v) { this.items[i - skipped] = value; } else { skipped++; }
      }
      while (skipped > 0) { this.items.pop(); skipped--; }
    };
    List.prototype.size = function () { return this.items.length; };
    function Item(v) { this.v = v; }
    Item.prototype.run = function (o) { return this.v - o.v; };
    function Twice(v) { this.v = v; }
    Twice.prototype.run = function (o) { return this.v * 2 + o.v; };
    var plans = [];
    function Plan() { this.list = new List(); }
    Plan.prototype.add = function (c) { this.list.add(c); };
    Plan.prototype.size = function () { return this.list.size(); };
    Plan.prototype.at = function (i) { return this.list.at(i); };
    Plan.prototype.total = function () {
      var s = 0;
      for (var i = 0; i < this.size(); i++) { var c = this.at(i), d = this.at(this.size() - 1 - i); s = s * 31 + c.run(d) | 0; }
      return s;
    };`;

  it("are copied, though the rare case of an access is long", async () => {
    await answersAsEngine(`${LISTS}
      function test() {
        plans.push(new Plan(), new Plan());
        var p = plans[1], out = [p.total()];
        for (var i = 0; i < 40; i++) { p.add(i % 3 ? new Item(i * 7) : new Twice(i)); out.push(p.total()); }
        p.list.remove(p.list.removeFirst()); p.list.remove(p.at(3)); return out.join() + p.total() + (p.at(40) === undefined) + (p.at(-1) === undefined) + p.at(37).v;
      }`);
    // The functions of the program in their order: the last is `total`, the one with the loop.
    const methods = [...found.calls].filter(([name]) => /__closure_\d+$/.test(name));
    expect(methods).toHaveLength(11);
    // Without the rule there are six. (#11101) The two `run`, of which one runs for each class, are copied too.
    expect(methods.at(-1)![1].filter((name) => name === "<anonymous-function>")).toHaveLength(0);
    expect([...found.steady]).toContain(".items");
  });

  const SUM = `
    List.prototype.total = function () {
      var s = 0;
      for (var i = 0; i < this.size(); i++) s = s * 31 + this.at(i).v | 0;
      return s;
    };
    var lists = [];`;

  it("find the list once in front of the loop", async () => {
    await answersAsEngine(`${LISTS}${SUM}
      function test() {
        lists.push(new List(), new List());
        for (var i = 0; i < 20; i++) lists[i % 2].add(new Item(i));
        return lists[0].total() + ";" + lists[1].total();
      }`);
    expect([...found.inLoops]).not.toContain(".items");
  });

  it("find it in each round if it may be another one", async () => {
    await answersAsEngine(`${LISTS}${SUM}
      List.prototype.move = function () {
        var s = "";
        for (var i = 0; i < this.size(); i++) { s += this.at(i).v; if (i === 3) this.items = [new Item(7), new Item(8)]; }
        return s;
      };
      function test() {
        lists.push(new List(), new List());
        for (var i = 0; i < 20; i++) lists[i % 2].add(new Item(i));
        return lists[0].move() + ";" + lists[0].total() + ";" + lists[1].move();
      }`);
    expect([...found.inLoops]).toContain(".items");
  });

  it("fail where the program does", async () => {
    await answersAsEngine(`${LISTS}${SUM}
      function total(list) { try { return list.total(); } catch (e) { return e instanceof TypeError; } }
      function test() {
        lists.push(new List(), null, undefined, new List());
        lists[3].items.push(new Item(1), null, new Item(2));
        return lists.map(total).join();
      }`);
  });

  it("see a list that grows while the loop runs", async () => {
    await answersAsEngine(`${LISTS}
      function test() {
        var p = new Plan(), q = p, seen = [];
        p.add(new Item(1));
        for (var i = 0; i < p.size(); i++) { seen.push(p.at(i).v); if (i < 30) q.add(new Item(i * 2)); }
        return seen.join();
      }`);
  });
});
