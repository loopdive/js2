// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9395: the methods that a derived class defines itself are direct calls, and answer as in the JS engine. */
import { describe, expect, it } from "vitest";
import { check, directCalls, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const TASKS = `
class Task { constructor(s) { this.s = s; } name() { return "task" + this.s; } }
class Idle extends Task { constructor(s) { super(s); this.v = 1; } run(p) { this.v++; return p === null ? this.v : p.id; } }
class Work extends Task { constructor(s) { super(s); this.w = 5; } run(p) { return this.s * this.w; } name() { return "work"; } }
class More extends Work { constructor(s) { super(s); this.m = 2; } run(p) { return this.m - this.w; } }
class Packet { constructor(id) { this.id = id; } }
class Block { constructor(t, p) { this.task = t; this.packet = p; } go() { return this.task.run(this.packet); } }
`;

describe("#9395 methods of derived classes", { timeout: 240_000 }, () => {
  it("calls them directly", async () => {
    const source = `${TASKS} function test() { const p = new Packet(7); const a = new Block(new Idle(1), p), b = new Block(new Work(2), null), c = new Block(new More(3), p), d = new Block(new Idle(4), null);
      return "" + a.go() + "," + b.go() + "," + c.go() + "," + d.go() + "," + d.go(); }`;
    await check(source, ["Block", "Idle", "More", "Packet", "Work"]);
    expect(directCalls()).toEqual(["a.go", "b.go", "c.go", "d.go", "super", "this.task.run"]);
  });

  // The prototype that `extends` made is not the one that instances get.
  it.each([
    ["a method that comes later", `Work.prototype.run = function () { return "new"; };`],
    ["a method of the parent that comes later", `delete Work.prototype.name; Task.prototype.name = () => "late";`],
    [
      "another parent of the prototype",
      `Object.setPrototypeOf(Work.prototype, { name() { return "other"; } }); delete Work.prototype.name;`,
    ],
    ["a method that is taken away", `delete Work.prototype.run;`],
    ["a store in the prototype property, which stays", `try { Work.prototype = Task.prototype; } catch (e) {}`],
  ])("sees %s", async (_, change) => {
    const source = `${TASKS} function show(w) { try { return "" + w.run(null) + w.name(); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
      function test() { const w = new Work(2); const before = show(w); ${change} return before + "," + show(w) + "," + show(new Work(3)) + "," + show(new More(4)); }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("keeps the getters of a parent and both prototypes", async () => {
    const source = `class P { constructor() { this.a = 1; } get x() { return "above"; } }
      class Q extends P { constructor() { super(); this.b = 2; } x2() { return this.x; } }
      function test() { const q = new Q(); let out = "" + q.x2(); try { q.x = 5; } catch (e) { out += "TypeError"; } return out + q.x + (Q.prototype === Object.getPrototypeOf(q)) + (Object.getPrototypeOf(Q.prototype) === P.prototype); }`;
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
