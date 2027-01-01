// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectSameNumber,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const local: NumberProgram = [
  `function factory(n, hit) {
     function left(x) { n += 1; return x ? right(x - 1) : n; }
     function right(x) { n += 2; return x ? left(x - 1) : n; }
     if (hit) return 7;
     return left(2) * 10 + right(1);
   }`,
  `return factory(4.5, true) * 10000 + factory(3.5, false) * 100 + factory(5.5, false);`,
];

const escaping: NumberProgram = [
  `function factory(n, hit) {
     function next(x) { return x ? again(x - 1) : ++n; }
     function again(x) { return x ? next(x - 1) : n; }
     const alias = next;
     if (hit) return alias;
     n += 2;
     return next;
   }`,
  `const a = factory(3.5, true), b = factory(4.5, false);
   return a === b ? -1 : a(2) * 100 + b(2) * 10 + a(0);`,
];

describe.each(["wasmgc", "linear"] as const)("environments after an early return on %s", (backend) => {
  async function check(program: NumberProgram) {
    const source = numberProgramSource(program);
    const expected = expectedNumber(source);
    const { run, value, wat } = await buildNumberProgram(source, backend, false, { emitWat: true });
    expect(value).toBe(expected);
    expect(run()).toBe(expected);
    if (!wat) throw new Error("Missing Wasm text for the factory");
    const factory = watFunction(wat, "factory");
    const arm = factory.indexOf("(else");
    expect(arm).toBeGreaterThan(0);
    const allocations = (body: string) =>
      backend === "wasmgc"
        ? (body.match(/\bstruct\.new\b/g) ?? []).length
        : watCallTargets(wat, body).filter((name) => /^__new_\d+$/.test(name)).length;
    return { before: allocations(factory.slice(0, arm)), after: allocations(factory.slice(arm)) };
  }

  it("creates the mutable cell and shared recursive closure only in the continuation", async () => {
    expect(await check(local)).toEqual({ before: 0, after: 2 });
  });

  it("retains the environment when the early return publishes an alias of the other result", async () => {
    const { before, after } = await check(escaping);
    expect(before).toBeGreaterThan(0);
    expect(after).toBe(0);
  });
  it("initializes a newly published function in the one arm that returns it", async () => {
    const placed = await check([
      `function factory(n, hit) {
         function bump(step) { return n += step; }
         if (hit) return null;
         n += 1;
         return bump;
       }`,
      `const empty = factory(1.5, true), f = factory(3.5, false), g = factory(4.5, false);
       if (empty !== null || f === g || f.length !== 1 || f.name !== "bump") return -1;
       return f(1) * 100 + g(2) * 10 + f(3);`,
    ]);
    expect(placed.before).toBe(0);
    expect(placed.after).toBeGreaterThan(0);
  });

  it("does not defer publication through an outer mutable binding", async () => {
    await expectSameNumber(
      [
        `function runOuter(n) {
         let saved;
         function make(x, hit) {
           function read() { return x; }
           saved = read;
           if (hit) return 7;
           return read();
         }
         const a = make(n, true), keep = saved;
         const b = make(n + 1, false);
         return a + keep() * 10 + b * 100 + saved() * 1000;
       }`,
        `return runOuter(3.5);`,
      ],
      backend,
    );
  });

  it("observes a getter exactly once across reentry, exceptions and mutations", async () => {
    await expectSameNumber(
      [
        `let calls = 0;
       function make(box, n) {
         function read() { return n + box.x; }
         if (box.done) return 7;
         return read();
       }`,
        `const obj = {x: 1, get done() {
         ++calls;
         if (calls === 1) throw 42;
         this.x = make({done: true, x: 0}, 9);
         return false;
       }};
       let caught = 0;
       try { make(obj, 2.5); } catch (e) { caught = e; }
       return make(obj, 1.5) + 10 * calls + 100 * caught;`,
      ],
      backend,
    );
  });

  it("keeps a closure read by the condition available on both paths", async () => {
    await expectSameNumber(
      [
        `let saved;
       function test(x) {
         function next() { return ++x; }
         if ((saved = next)() > 5) return 7;
         return next();
       }`,
        `const a = test(5.5), b = saved, c = test(1.5);
        return a * 1000 + b() * 100 + c * 10 + saved();`,
      ],
      backend,
    );
  });
});
