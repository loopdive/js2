// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6893) An array of linear memory that grows moves, and its other names must read it at the new place.
import { expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAM = `
  export function writeFarPastTheEnd(): number {
    const values = [1.5, -2.25];
    const alias = values;
    alias[31] = 3.75;
    return values[31];
  }
  export function pushedValues(): number {
    const a = [7];
    for (let i = 1; i <= 30; i++) a.push(i);
    return a[0] + a[1] + a[30] + a.length;
  }
  export function otherName(): number {
    const a = [1];
    const b = a;
    for (let i = 0; i < 20; i++) a.push(i);
    return b.length + b[20];
  }
`;

it("#6893 an array that moved is read at its new place", async () => {
  const { js2, node } = await allAnswersWith({ target: "linear" }, PROGRAM);
  expect(js2).toEqual(node);
});
