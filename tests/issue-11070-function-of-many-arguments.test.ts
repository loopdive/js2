// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11070: `Function` as a value makes a function of any number of parameters. */
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const PROGRAM = `
  const F = Function;
  class Made extends Function {}
  export const spread = (names, text) => {
    const made = new F(...names.split(" "), text);
    return [made(1, 2, 3, 4), made.length, String(made)].join();
  };
  export const called = (text) => [F("a", "b = 2", "...rest", text)(1, undefined, 5, 6), [F][0]("a", "b", "c", "rest", text)(1, 2, 3, [])].join();
  export const reflected = (text) => {
    const texts = ["a", "b", "c", text];
    return [Reflect.construct(F, texts), F.apply(null, texts)].map((made) => made(1, 2, 3)).join();
  };
  export const extended = (text) => { const made = new Made("a", "b", "c", text); return [made(1, 2, 3), made instanceof Made].join(); };
  export const evaluated = (text) => [[text, 1].reduce(eval), [eval][0](text, 1, 2, 3), [eval][0](5, 1, 2, 3)].join();
  export const thrown = (text) => { try { return new F("a", "b", "c", text); } catch (error) { return error.name; } };`;

itAnswersAsNode([
  [
    "makes functions of more than two parameters",
    PROGRAM,
    [
      ["spread", "a b c d", "return [a, b, c, d, arguments.length].join()"],
      ["spread", "a", "return a"],
      ["called", "return a + b + rest.length"],
      ["reflected", "return c - a"],
      ["extended", "return a + b + c"],
      ["evaluated", "40 + 2"],
      ["thrown", "return ("],
    ],
  ],
]);
