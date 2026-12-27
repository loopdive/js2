// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7146: `join` of an array that other methods hand on answers as in Node, whatever the elements are stored as.
import { expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const CHAINS = [
  `keys.sort().join("-")`,
  `keys.sort((x, y) => (x < y ? -1 : 1)).join(",")`,
  `keys.slice().sort().join(",")`,
  `keys.sort().sort().join()`,
  `keys.reverse().sort().join()`,
  `keys.concat([]).sort().join()`,
  `keys.sort((x, y) => (x < y ? -1 : 1)).sort().join()`,
  `keys.filter((x) => x !== "b").sort().join(",")`,
  `keys.filter((x) => x !== "b").join(",")`,
];
const ARRAYS = {
  counted: `const keys = []; for (const k in { c: 1, a: 2, b: 3 }) keys.push(k);`,
  pushed: `const keys = []; keys.push("y"); keys.push("b");`,
  literal: `const keys = ["c", "a", "b"];`,
};

it("#7146 every chain that ends in join answers as in Node", async () => {
  const source = Object.entries(ARRAYS)
    .flatMap(([name, make]) => CHAINS.map((chain, i) => `export function ${name}${i}() { ${make} return ${chain}; }`))
    .concat(
      `const top = []; for (const k in { b: 1, a: 2 }) top.push(k);`,
      `export function module() { return top.sort().join("|"); }`,
    )
    .join("\n");
  const { js2, node } = await allAnswersWith({ fileName: "program.js", allowJs: true }, source);
  expect(js2).toEqual(node);
});
