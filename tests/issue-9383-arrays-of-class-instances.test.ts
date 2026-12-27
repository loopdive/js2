// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9383: arrays of `class` instances, also in several modules, answer as in the JS engine, and the program's arrays are proven. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { check, checkModules, engineAnswerOf, hadArrays, run } from "./helpers/sealed-programs.js";

const SHAPES = `
class Shape { constructor(name) { this.name = name; } area() { return 0; } twice() { return this.area() * 2; } }
class Circle extends Shape { constructor(r) { super("circle"); this.r = r; } area() { return 3 * this.r * this.r; } }
class Rect extends Shape { constructor(w, h) { super("rect"); this.w = w; this.h = h; } area() { return this.w * this.h; } }
class Square extends Rect { constructor(s) { super(s, s); this.name = "square"; } }
`;

/** The arrays that `makers` names are proven in the program, and what they are said to hold is true as it runs. */
function expectArrays(source: string, makers: readonly string[]): void {
  const checked = checkArrays(`${source}\ntest();`);
  expect(checked.wrong).toEqual([]);
  expect(checked.thrown).toBeUndefined();
  expect(checked.makers).toEqual(expect.arrayContaining([...makers]));
}

describe("#9383 arrays of class instances", { timeout: 240_000 }, () => {
  it("holds a family with a string field", async () => {
    const source = `${SHAPES} function test() {
      const shapes = [new Circle(1), new Rect(2, 3), new Square(4)]; shapes.push(new Circle(5)); let s = "";
      for (let i = 0; i < shapes.length; i++) { const x = shapes[i]; s += x.name + x.area() + "/" + x.twice() + (x instanceof Rect) + " "; }
      const last = shapes.pop(); last.r = 7; shapes[0] = last; s += shapes[0].area() + String(shapes[0] === last) + shapes.length + (shapes[9] === undefined); return s; }`;
    expectArrays(source, ["[new Circle(1), new Rect(2, 3), new Square(4)]"]);
    await check(source, ["Circle", "Rect", "Square"]);
  });

  it.each([
    ["a constructor", `class B { constructor(l) { this.l = l; } }`],
    ["super", `class A { constructor(l) { this.l = l; } } class B extends A { constructor(l) { super(l); } }`],
    ["a constructor that is not written", `class A { constructor(l) { this.l = l; } } class B extends A {}`],
    [
      "super in an arrow",
      `class A { constructor(l) { this.l = l; } } class B extends A { constructor(l) { (() => super(l))(); } }`,
    ],
  ])("passes through %s", async (_, classes) => {
    const source = `${SHAPES} ${classes} class N { constructor(l) { this.l = l; } } function test() {
      const b = new B([new Circle(2), null]); const n = new N([1, 2.5]); b.l.push(new Square(3)); n.l.push(-0);
      return [b.l.length, b.l[0].area(), b.l[1] === null, b.l[2].name, 1 / n.l[2], n.l.pop() + n.l[1], n.l.length].join(); }`;
    expectArrays(source, ["[new Circle(2), null]", "[1, 2.5]"]);
    const { answer, sealed } = await run(source);
    expect([answer, hadArrays()]).toEqual([engineAnswerOf(source), true]);
    expect(sealed).toEqual(expect.arrayContaining(["Circle", "N", "Square"]));
  });

  it("refuses an array that a superclass of the engine takes", () => {
    const { makers, wrong } = checkArrays(
      `class L extends Array { constructor(l) { super(l); } } const inner = [1, 2]; const l = new L(inner); l[0][0] = "x"; l.length;`,
    );
    expect([makers, wrong]).toEqual([[], []]);
  });

  it("refuses an array that a constructor hands to other code", () => {
    const { makers, wrong } = checkArrays(
      `class B { constructor(l) { this.l = l; this.k = Object.keys(l).length; } } const b = new B([1, 2]); b.l[0];`,
    );
    expect([makers, wrong]).toEqual([[], []]);
  });

  // Neither the field nor the property that the language reads is an expression with the array.
  it.each([
    ["a field on it", "class B extends A { x = 5; }", "new B(a); out += h.get(1);"],
    ["an element as a field", "class B extends A { 0 = 7; }", "new B(a); out += h.get(0) + a[1];"],
    ["a private field on it", "class B extends A { #p = 5; }", "new B(a); h.l.push(8); out += h.l.length;"],
    ["a field two classes above", "class M extends A {} class B extends M { 0 = 9; }", "new B(a); out += h.get(0);"],
    [
      "an iterator's result",
      "",
      `let c = 0; const it = { [Symbol.iterator]() { return { next() { return c++ > 2 ? { done: true } : h.l; } }; } };
        for (const x of it) out += String(x); out += h.get(1);`,
    ],
    [
      "an iterator",
      "",
      `const it = { [Symbol.iterator]() { return h.l; } }; try { for (const x of it) out += x; } catch (e) { out += e instanceof TypeError; } out += h.get(1);`,
    ],
  ])("sees that the language uses %s", async (_, classes, body) => {
    const source = `class S { constructor(n) { this.n = n; } area() { return this.n; } }
      class H { constructor(l) { this.l = l; } get(i) { return this.l[i]; } }
      class A { constructor(l) { return l; } } ${classes}
      function test() { const s = new S(3), a = [1, 2], h = new H(a); let out = "" + s.area(); ${body} return out; }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("holds linked nodes, scheduled and filled from holes", async () => {
    const source = `class Task { constructor(id, next) { this.id = id; this.next = next; this.queue = null; } add(p) { if (this.queue === null) this.queue = [p]; else this.queue.push(p); return this; } }
      class Packet { constructor(v) { this.v = v; this.data = new Array(4); for (let i = 0; i < 4; i++) this.data[i] = v * i; } sum() { let s = 0; for (let i = 0; i < this.data.length; i++) s += this.data[i]; return s; } }
      class Scheduler { constructor() { this.blocks = new Array(6); this.list = null; } add(id) { this.list = new Task(id, this.list); this.blocks[id] = this.list; return this.list; } }
      function test() { const s = new Scheduler(); for (const id of [1, 3, 5]) s.add(id).add(new Packet(id)).add(new Packet(id * 2)); let out = "";
        for (let t = s.list; t !== null; t = t.next) out += t.id + ":" + t.queue[0].sum() + "," + t.queue[1].sum() + " ";
        for (let i = -1; i < 7; i++) { const b = s.blocks[i]; out += b == null ? "-" : b.queue.length; }
        return out + (s.blocks[3] === s.list.next); }`;
    expectArrays(source, ["new Array(6)", "[p]"]);
    await check(source, ["Packet", "Scheduler", "Task"]);
  });

  it("holds across modules", async () => {
    await checkModules(
      {
        "shapes.mjs": SHAPES.replaceAll("\nclass", "\nexport class"),
        "world.mjs": `import { Circle, Square } from "./shapes.mjs";
          export class World { constructor() { this.shapes = []; } add(s) { this.shapes.push(s); return this; } total() { let t = 0; for (let i = 0; i < this.shapes.length; i++) t += this.shapes[i].area(); return t; } }
          export const world = new World().add(new Circle(1)).add(new Square(3));`,
        "main.mjs": `import { world } from "./world.mjs"; import { Rect } from "./shapes.mjs";
          export function test() { const before = world.total(); world.add(new Rect(2, 5)); world.shapes[0] = world.shapes[2]; return [before, world.total(), world.shapes.length, world.shapes[1].name, world.shapes[7] === undefined].join(); }`,
      },
      ["Circle", "Rect", "Square", "World"],
    );
    expect(hadArrays()).toBe(true);
  });
});
