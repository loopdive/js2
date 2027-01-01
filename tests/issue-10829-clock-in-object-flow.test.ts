// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10829) The object flow knows `performance.now()`. It took the call for one of unknown code, which can parse a text
// of the program and hand back what it finds, so that a key may be "constructor" and lead to a built-in.
import { describe, expect, it } from "vitest";
import { run } from "./helpers/sealed-programs.js";

const ROWS: readonly (readonly [name: string, code: string, answer: string, sealed?: string])[] = [
  [
    "a text of the program has a key that leads to a built-in",
    `const text = '{"constructor": 1, "if": 2}'; const words = { if: (p) => p.twice() };
     const word = text.slice(20, 22), other = text.slice(2, 13);
     see(words[word](new P(3))); see(words[other] === Object);`,
    "6,true",
    "P",
  ],
  [
    "of the global object",
    `const clock = globalThis.performance; see(clock === performance); see(clock.now() >= 0);`,
    "true,true",
  ],
  ["taken out of its object", `const { now } = performance; see(typeof now.call(null));`, "number"],
  [
    "what it has",
    `see(typeof performance.mark); see(Object.getOwnPropertyNames(performance).join()); see(performance.now.length);`,
    "undefined,now,0",
  ],
  ["timeOrigin", `see(typeof performance.timeOrigin);`, "number"],
  [
    "timeOrigin, which asks a clock of the program",
    `let reads = 0; performance.now = () => { reads++; return 1; }; Date.now = () => { reads = "b" + reads; return 1000; };
     see(performance.timeOrigin); see(reads);`,
    "999,NaN",
  ],
  [
    "timeOrigin in a copy of the object",
    `const p = new P(1); Date.now = () => { p.x = "mine"; return 5; }; const all = { ...performance };
     see("timeOrigin" in all); see(p.x);`,
    "true,mine",
    "P",
  ],
  [
    "the accessor of timeOrigin",
    `const p = new P(1); Date.now = () => { p.x = "mine"; return 5; };
     Object.getOwnPropertyDescriptor(performance, "timeOrigin").get(); see(p.x);`,
    "mine",
    "P",
  ],
  ["another function in its place", `performance.now = () => new P(4); see(performance.now().twice());`, "8", "P"],
  [
    "another by a key that is not spelled",
    `performance[["n", "ow"].join("")] = () => new P(2); see(performance.now().twice());`,
    "4",
  ],
  [
    "an accessor in its place",
    `Object.defineProperty(performance, "now", { get() { return () => new P(21).x; } }); see(performance.now());`,
    "21",
    "P",
  ],
  ["another object in its place", `globalThis.performance = { now: () => new P(7) }; see(performance.now().x);`, "7"],
  [
    "the name for a variable of the program",
    `{ const performance = { now: () => new P(26) }; see(performance.now().x); }`,
    "26",
    "P",
  ],
  [
    "an instance that it keeps",
    `performance.kept = new P(5); see(performance.kept.twice()); performance.kept.x = 9; see(performance.kept.x);`,
    "10,9",
    "P",
  ],
  [
    "what it inherits",
    `Object.prototype.extra = new P(6); see(performance.extra.twice()); see(performance.now.extra.x);`,
    "12,6",
    "P",
  ],
  [
    "a method that numbers inherit",
    `Number.prototype.twice = () => new P(11); see(performance.now().twice().x);`,
    "11",
    "P",
  ],
];

describe.each(["standalone", "linear"] as const)("#10829 — the clock in the object flow, %s", (target) => {
  it.each(ROWS)(
    "%s",
    async (_name, code, answer, sealed) => {
      const source = `class P { constructor(x) { this.x = x; } twice() { return this.x * 2; } }
      const out = []; const see = (value) => void out.push(String(value));
      const start = performance.now(); ${code}
      function test() { return start >= 0 && out.join(); }`;
      expect(await run(source, "real", { target })).toEqual({ answer, sealed: sealed ? [sealed] : [] });
    },
    60_000,
  );
});
