// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#1724 WASI number formatting must not corrupt string constants", () => {
  itAnswersAsNode([
    [
      "the 'received' literal survives interleaved number formatting (the #389 repro)",
      `export function main(): void {
  let i = 0;
  while (i < 5) {
    const n = 60 + i;
    console.error(\`[host] received \${n} chars\`);
    i = i + 1;
  }
}`,
      { main: [] },
    ],
    [
      "formats zero, negatives, and large ints without touching the surrounding literal",
      `export function main(): void {
  console.error(\`A=\${0} B=\${-17} C=\${2147483647} D=\${1234567890} done\`);
  console.error(\`literal stays clean\`);
}`,
      { main: [] },
    ],
    [
      "a number written between two literals leaves both literals intact",
      `export function main(): void {
  console.log(\`prefix-\${42}-suffix\`);
}`,
      { main: [] },
    ],
  ]);
});
