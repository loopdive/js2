// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10151: a library with a stored proof (#10137) leaves a program the proven types of its functions. */
import { describe, expect, it } from "vitest";
import { GLOBAL_LIBRARIES } from "../src/compiler/global-libraries.js";
import { runAll } from "./helpers/number-vector-programs.js";
import { proven } from "./helpers/proven-functions.js";

const SLOW = 180_000;
const library = (name: string) => GLOBAL_LIBRARIES.filter((supply) => supply.library.name === name);
const PROGRAM = `
  function at(text, i) { return text.charCodeAt(i); }
  function sum(text) { let sum = 0; for (let i = 0; i < text.length; i++) sum += at(text, i); return sum; }`;
const TYPES = ["at(text string, i number) number", "sum(text string) number"];
const typesBeside = (name: string, program: string) => proven({ "main.js": program }, "main.js", library(name));

describe("#10151 the proven types of a program on a library", () => {
  it.each(["timers", "microtasks", "performance", "text-encoder", "text-decoder"])(
    "are those of the program alone beside %s",
    (name) => {
      expect(typesBeside(name, `${PROGRAM} sum("ab");`)).toEqual(TYPES);
      expect(typesBeside(name, `${PROGRAM} export const all = sum("ab");`)).toEqual(TYPES);
    },
  );

  it("are only those of numbers beside one without a proof", () => {
    expect(typesBeside("time-origin", `${PROGRAM} export const all = sum("ab");`)).toEqual(["at(text, i number)"]);
  });

  it("leave out a script's function that the library reads", () => {
    // `timers` calls `x.refresh()`, and the object that it calls that on could be the global one.
    const program = "function refresh(text) { return text.length; } function other(text) { return text.length; }";
    expect(typesBeside("timers", `${program} refresh("a"); other("a");`)).toEqual(["other(text string) number"]);
  });
});

describe.each(["standalone", "linear"] as const)("#10151 programs on a library on %s", (target) => {
  it(
    "pass values of every type to a function that the library calls",
    async () => {
      const program = `${PROGRAM}
        function kind(value) { return value === undefined ? 1 : 2; }
        export function run() { clearTimeout(setTimeout(kind, 0, "x")); return sum("ab") * 100 + kind("a") * 10 + kind(); }`;
      // The engine's side has no `setTimeout`.
      expect((await runAll(program, ["run"], target)).values).toEqual([19_521]);
    },
    SLOW,
  );
});
