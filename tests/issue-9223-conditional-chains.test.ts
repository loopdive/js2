// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9223) A chain of 40 conditionals: with work that doubles for every link, its compile does not end.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const LINKS = Array.from({ length: 40 }, (_, index) => index);

it.each([
  ["with a last arm of another kind", (index: number) => `"${index}"`, "undefined"],
  ["with arms of two kinds in turn", (index: number) => (index % 2 ? `"${index}"` : `${index}`), "-1"],
])("#9223 %s", async (_what, arm, last) => {
  const chain = LINKS.map((index) => `kind === ${index} ? ${arm(index)} : `).join("");
  const text = `const pick = (kind) => ${chain}${last};
for (const kind of [0, 1, 38, 39, 40, "1"]) console.log(typeof pick(kind) + " " + String(pick(kind)));`;
  await modulesPrintAsNode({ "entry.mjs": text });
});
