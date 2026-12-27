import { describe, it } from "vitest";
import { assertEquivalent } from "./standalone-helpers.js";

/** Generators that use what `next(value)` sends as a part of an expression. */
const CASES = {
  "without a value, as the argument of a function called in place": `
    function *gen(): Generator<undefined, number, number> {
      return (function(arg: number): number { return arg + 1; }(yield));
    }
    export function test(): number {
      const iter = gen();
      iter.next();
      const result = iter.next(42);
      return result.done ? result.value as number : -1;
    }`,
  "with a value, as an initializer": `
    function *gen(): Generator<number, number, number> {
      const x: number = yield 10;
      return x + 1;
    }
    export function test(): number {
      const iter = gen();
      const first = iter.next();
      return first.done ? -1 : first.value * 100 + iter.next(4).value;
    }`,
  "between two strings": `
    let result: string = "";
    function *gen(): Generator<undefined, undefined, string> { result = "a" + (yield) + "b"; }
    export function test(): string {
      const iter = gen();
      iter.next();
      iter.next("-");
      return result;
    }`,
  "without a value, as an argument": `
    function identity(x: number): number { return x; }
    function *gen(): Generator<undefined, number, number> { return identity(yield); }
    export function test(): number {
      const iter = gen();
      iter.next();
      const result = iter.next(5);
      return result.done ? result.value as number : -1;
    }`,
};

describe("yield as an expression (#763)", () => {
  for (const [name, source] of Object.entries(CASES)) {
    it(name, () => assertEquivalent(source, [{ fn: "test", args: [] }]));
  }
});
