// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #11032 — An async function or a generator with code behind a statement that always throws.
import { it } from "vitest";
import { answersAsNode } from "./helpers/cases-as-node.js";

/** Calls `fn(3, true)` and answers the message of its error. */
const messageOf = (fn: string): string =>
  `${fn}\n try { return await fn(3, true); } catch (error) { return error.message; }`;

it("compiles code that no path reaches", { timeout: 240_000 }, async () => {
  await answersAsNode({
    "behind an endless loop": messageOf(`async function fn(a, b) {
      while (true) { a = (await a) - 1; if (a < 1) throw new Error("end"); }
      if (b) return 1;
      return 2;
    }`),
    "behind a try whose catch throws": messageOf(`async function fn(a, b) {
      try { await a; throw new Error("first"); } catch (error) { throw new Error("then " + error.message); }
      if (b) return 1;
      return 2;
    }`),
    "behind an if whose arms both throw": messageOf(`async function fn(a, b) {
      if (await a) { throw new Error("yes"); } else { throw new Error("no"); }
      if (b) return 1;
      return 2;
    }`),
    "in a generator": `function* fn(a, b) {
      try { yield a; throw new Error("first"); } finally { throw new Error("last"); }
      if (b) return 1;
      return 2;
    }
    const values = [];
    try { for (const value of fn(3, true)) values.push(value); } catch (error) { values.push(error.message); }
    return values;`,
  });
});
