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

/** Ways to run a timer's method, which stores a truth value, on an object of the program. */
const RECEIVERS: readonly (readonly [how: string, code: string])[] = [
  ["inherits from a timer", "const own = Object.create(timer); own.isActive = 'yes'; own.close();"],
  ["has a timer as its prototype", "const own = { __proto__: timer, isActive: 'yes' }; own.close();"],
  ["has the method, too", "const own = { close: timer.close, isActive: 'yes' }; own.close();"],
  ["is given to the method", "const own = Object.create(timer); own.isActive = 'yes'; timer.close.call(own);"],
  ["is bound to the method", "const own = Object.create(timer); own.isActive = 'yes'; timer.close.bind(own)();"],
];
const IS_SET = "function isSet(state) { return (state + '').length > 3; }";
const TIMER = "const timer = setTimeout(() => {}, 1);";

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

  it.each(RECEIVERS)("know that the library may store in an object that %s", (_, code) => {
    const program = (change: string) => `${IS_SET} ${TIMER} ${change} isSet(own.isActive); isSet("no"); export {};`;
    expect(typesBeside("timers", program(code))).toEqual([]);
    expect(typesBeside("timers", program("const own = { isActive: 'yes' };"))).toEqual(["isSet(state string)"]);
  });

  it("leave out a script's function that the library reads", () => {
    // `timers` calls `x.refresh()`, and the object that it calls that on could be the global one.
    const program = "function refresh(text) { return text.length; } function other(text) { return text.length; }";
    expect(typesBeside("timers", `${program} refresh("a"); other("a");`)).toEqual(["other(text string) number"]);
  });
});

describe.each(["standalone", "linear"] as const)("#10151 programs on a library on %s", (target) => {
  // The engine's side has no `setTimeout`, so the answers are Node's, written down.
  const answers = async (code: string, value: unknown) =>
    expect((await runAll(`${PROGRAM} ${code}`, ["run"], target)).values).toEqual([value]);

  it(
    "pass any value to a function that the library calls",
    () =>
      answers(
        `let kinds = 0;
        function kind(value) { kinds = kinds * 10 + (value === undefined ? 1 : 2); }
        kind("a");
        setTimeout(kind, 0, 5);
        setTimeout(kind, 0);
        await new Promise((resolve) => setTimeout(resolve, 5));
        export function run() { return sum("ab") * 1000 + kinds; }`,
        195_221,
      ),
    SLOW,
  );

  it(
    "see what the library stores in an object of the program",
    () =>
      answers(
        `${IS_SET}
        export function run() {
          ${TIMER} const own = { __proto__: timer, isActive: "yes" }; own.close(); clearTimeout(timer);
          return (isSet(own.isActive) ? 10 : 20) + (isSet("no") ? 1 : 2);
        }`,
        12,
      ),
    SLOW,
  );
});
