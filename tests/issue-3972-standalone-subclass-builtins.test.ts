// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#3972) `class Sub extends <builtin>` on the standalone target: the instance is one of both classes, and the
// arguments of its construction are evaluated. (#9599) A module's class that extends Function ends at its `super(…)`:
// `issue-7840-prepared-class-values.test.ts`.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

/** Each parent with the arguments of `new Sub(…)`. */
const PARENTS = [
  ["ArrayBuffer", "8"],
  ["DataView", "new ArrayBuffer(8)"],
  ["Date", ""],
  ["Promise", "() => {}"],
  ["RegExp", '"a"'],
  ["WeakRef", "{}"],
] as const;

describe("#3972 standalone `class Sub extends <builtin>`", () => {
  itAnswersAsNode([
    ...PARENTS.map(
      ([parent, args]) =>
        [
          `an instance of a class that extends ${parent}`,
          `class Sub extends ${parent} {}
           export function test() { const s = new Sub(${args}); return s instanceof Sub && s instanceof ${parent}; }`,
          { test: [] },
        ] as const,
    ),
    [
      "a class expression",
      `const Sub = class extends Date {};
       export function test() { return new Sub() instanceof Sub; }`,
      { test: [] },
    ],
    [
      "two constructions with a different number of arguments",
      `class Sub extends Date {}
       export function test() { return [new Sub() instanceof Sub, new Sub(1234).getTime()].join(); }`,
      { test: [] },
    ],
    [
      "the side effects of an argument",
      `let seen = 0;
       function bump() { seen = seen + 1; return 5; }
       class Sub extends Date {}
       export function test() { return new Sub(bump()).getTime() * 10 + seen; }`,
      { test: [] },
    ],
  ]);
});
