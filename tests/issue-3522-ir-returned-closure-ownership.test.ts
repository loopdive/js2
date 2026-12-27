// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3522: a function that returns a function.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

const PROGRAMS: Record<string, string> = {
  "a function that keeps an argument": `
    function make(offset: number): (value: number) => number {
      return (value: number): number => value + offset;
    }
    export function run(input: number): number {
      const add = make(2);
      return add(input);
    }`,
  "held by a var": `
    function makeAdder(offset: number): (value: number) => number {
      return (value: number): number => value + offset;
    }
    export function run(input: number): number {
      var add = makeAdder(2);
      return add(input);
    }`,
  "a local function with the name of the outer one": `
    function make(offset: number): (value: number) => number {
      return (value: number): number => value + offset;
    }
    export function run(input: number): number {
      const make = (offset: number): number => offset + input;
      const add = make(2);
      return add;
    }`,
};

describe("#3522 a returned function", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_title, source) => {
    const { js2, node } = await bothAnswers(source, "run", [40]);
    expect(js2).toEqual(node);
  });
});
