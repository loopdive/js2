// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9353 — a program that sets its own `globalThis.process` reads it by its bare name, also where its text names a
// Node module (`node:…`), for which the checker declares `process` itself.
import { it } from "vitest";

import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const OWN = `globalThis.process = { env: { MODE: "test" }, version: "v0" };`;
const READS = `console.log(typeof process, process.version, process.env.MODE);
console.log(typeof process !== "undefined" && process.env.NOTHING === undefined);`;

it.each([
  ["a comment that names a Node module", { "entry.mjs": `// node:buffer\n${OWN}\n${READS}` }],
  [
    "a module that sets it for another",
    { "entry.mjs": `import "./own.mjs";\n${READS}`, "own.mjs": `// node:process\n${OWN}\nexport {};` },
  ],
  ["no Node module named", { "entry.mjs": `${OWN}\n${READS}` }],
])("%s", (_, files) => modulesPrintAsNode(files));
