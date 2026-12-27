// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #3125: a promise resolved with an object whose `then` getter throws rejects with what it threw. */
import { expect, it } from "vitest";
import { printedLines } from "./helpers/both-answers.js";

it("#3125 the `then` getter of a resolved object is asked, and may throw", async () => {
  const printed = await printedLines(`
    const thrown = { marker: 7 };
    const inline = Object.defineProperty({}, "then", { get: function () { throw thrown; } });
    const later = {};
    Object.defineProperty(later, "then", { get: function () { throw thrown; } });
    const uncallable = Object.defineProperty({}, "then", { get: function () { return 5; } });
    const told = (name, promise, expected) =>
      promise.then(
        (value) => console.log(name, "fulfilled", value === expected),
        (error) => console.log(name, "rejected", error === expected),
      );
    async function main() {
      await told("inline", Promise.resolve(inline), thrown);
      await told("later", Promise.resolve(later), thrown);
      await told("returned", Promise.resolve(1).then(() => inline), thrown);
      await told("uncallable", Promise.resolve(uncallable), uncallable);
    }
    main();
  `);
  expect(printed).toEqual([
    "inline rejected true",
    "later rejected true",
    "returned rejected true",
    "uncallable fulfilled true",
  ]);
});
