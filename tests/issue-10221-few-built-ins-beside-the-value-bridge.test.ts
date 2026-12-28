// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10221) The compiler's own code for exports with strings and arrays doesn't bring in the methods of all built-ins.
import { afterEach, describe, expect, it } from "vitest";
import { build, run, type Target } from "./helpers/web-page.js";
import { answerOf, asking, heldMethods, WAYS } from "./helpers/asked-keys.js";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

const LISTS = `
export function join(list) { return list.map((each) => "<" + each + ">").join(""); }
export function gaps() { return [1, , "a"]; }`;

// Without a page a constructor holds only the functions that the program names.
const FOUND = WAYS.filter(([way]) => way !== "`in`" && way !== "a read off a number's constructor");

describe.each<Target>(["standalone", "linear"])("built-ins beside exports with strings and arrays (%s)", (target) => {
  it("are only those that the program can reach", async () => {
    const result = await build(LISTS, target, { fileName: "main.js", emitWat: true });
    const methods = heldMethods(result.wat);
    expect(methods.size).toBeLessThan(40);
    for (const name of ["String.prototype.padStart", "Array.prototype.copyWithin"]) expect(methods).not.toContain(name);
    const { api } = run(result);
    expect(api.join!(["a", 1])).toBe("<a><1>");
    const gaps = api.gaps!() as unknown[];
    expect([gaps.length, 0 in gaps, 1 in gaps, gaps[2]]).toEqual([3, true, false, "a"]);
  });
});

it.each(FOUND)("the methods of built-ins are all there for %s", async (_, answer) => {
  const { api } = run(await build(asking(answer), "standalone", { fileName: "main.js" }));
  expect(api.asked!()).toBe(answerOf(answer));
});
