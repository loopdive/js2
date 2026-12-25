// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9282) A chain of 40 conditionals compiles: each used to double the time of the one inside it.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const chain = (arm: (index: number) => string, last: string): string =>
  Array.from({ length: 40 }, (_, index) => `key === "k${index}" ? ${arm(index)} : `).join("") + last;

it.each([
  ["objects", chain((index) => `{ found: ${index} }`, "{ found: -1 }")],
  ["numbers and texts", chain((index) => (index % 2 ? String(index) : `"t${index}"`), "-1")],
])(
  "a chain of %s",
  async (_title, choice) => {
    await agreesWithNode(
      `function choose(key) { return ${choice}; }
     var out = ["k0", "k7", "k38", "none"].map(function (key) { return JSON.stringify(choose(key)); }).join();`,
      true,
      runnerOptions(),
    );
  },
  60_000,
);
