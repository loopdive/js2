// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9445) The object flow does not know that a guarded key (#9190) misses a built-in, so a build with `guardKeys` takes no
// types from it. A merge had dropped the option on its way to the analysis.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";

const SOURCE = `function isMissing(value) { return value === undefined; }
export function test() { const key = "PI"; return isMissing(Math[key]); }`;

it.each([
  ["proves the type of a parameter", false, ["number"]],
  ["proves none where keys are guarded", true, []],
])("%s", (_name, guardsKeys, types) => {
  const { entryFile, program } = analyzeMultiSource({ "./a.js": SOURCE }, "./a.js", undefined, { allowJs: true });
  const proven = standaloneSourceAnalysis({ guardsKeys }).provenTypes!(program, [entryFile], entryFile);
  expect(proven.map(({ type }) => type)).toEqual(types);
});
