// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8739 — an eval of an empty text binds nothing, so the Script beside it stays the only one the realm starts with.
// The check of the prepared program counted the empty text as a second one and refused the program.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  ["an empty text before another eval", `var g = eval(""), out = String(g); g = eval("1"); out += g;`],
  ["an empty text after another eval", `var g = eval("1"), out = String(g); g = eval(""); out += g;`],
  ["a text of one comment", `var g = eval("#!2\\n"), out = String(g); g = eval("1"); out += g;`],
  ["an eval that declares a var", `eval(""); eval("var made = 3;"); var out = String(made);`],
])(
  "%s",
  async (_name, source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180_000,
);
