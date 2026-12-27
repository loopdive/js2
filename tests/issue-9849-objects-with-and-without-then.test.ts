// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9849) One object of the analysis stands for several of a run. `await` calls the `then` of those that have one, and
// hands on the others.
import { it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const awaitBoth = (makeBoth: string, use: string): string => `${makeBoth}
function twice(x) { return x + x; }
async function run() { const a = await quick, b = await other; print(twice(a)); print(twice(b)); print(${use}); }
run();`;

it.each([
  [
    "that one function makes",
    awaitBoth(
      `function make(isQuick) { const made = { v: 1 }; if (isQuick) made.then = (settle) => settle(1); return made; }
const quick = make(true), other = make(false);`,
      "b.v",
    ),
  ],
  [
    "that are buffers",
    awaitBoth(
      "const quick = new ArrayBuffer(1), other = new ArrayBuffer(8); quick.then = (settle) => settle(1);",
      "b.byteLength",
    ),
  ],
])("#9849: awaits objects with and without a `then` %s", (_name, source) => printsAsNode(source, ["wasmgc", "linear"]));
