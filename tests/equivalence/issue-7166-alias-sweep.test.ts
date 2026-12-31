// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";
import { aliasSweepCases } from "./issue-7166-alias-sweep.js";

// Generated use-form sweep (issue-7166-alias-sweep.ts). The default run is a
// thinned slice (the mixed source, `a.sort()`); JS2WASM_FULL_SWEEP=1 runs all
// 2,328 programs.
// #8896 gap: the length of a number array read before its `const` or `let` stops the program (REFUSED)
const REFUSED = /^local (const|let) num .*: TDZ read$/;

describe("#7166 alias use-form sweep", () => {
  const programs = aliasSweepCases(process.env.JS2WASM_FULL_SWEEP === "1");
  programsAgreeWithNode(programs, { extension: "js", isGap: (title) => REFUSED.test(title) });
});
