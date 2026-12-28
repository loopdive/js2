// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { markLibrarySource } from "../src/ir/realm-library/program-parts.js";
import { REALM_CODE } from "../src/ir/program/dynamic-realm-code.js";

function reached(trailer: string, library = false) {
  const name = "./entry.js";
  const code = `
    export const loaded = true;
    function unused() { return 7; }
    function helper() { return 42; }
    function ${REALM_CODE}() { return helper(); }
    ${trailer}`;
  const { entryFile, checker } = analyzeMultiSource({ [name]: code }, name, undefined, { allowJs: true });
  if (library) markLibrarySource(entryFile, { name: "test", globals: [], members: [] });
  const { functions } = knownTypes(entryFile, checker, { isCompiled: true }).flow;
  return entryFile.statements.slice(1, 4).map((fn) => functions.isEverReached(fn));
}

describe("implicit realm calls", () => {
  it("reaches the dispatcher and its callee without keeping every function", () => {
    expect(reached("")).toEqual([false, true, true]);
  });

  it("allows the evaluator to run before a module finishes initializing", () => {
    const file = "./entry.js";
    const text = `
      const ready = 1;
      export function later() { return ready; }
      function ${REALM_CODE}() { return ready; }`;
    const { entryFile, checker } = analyzeMultiSource({ [file]: text }, file, undefined, { allowJs: true });
    const types = knownTypes(entryFile, checker, { isCompiled: true });
    const initialized = entryFile.statements.filter(ts.isFunctionDeclaration).map((fn) => {
      const first = fn.body!.statements[0]!;
      if (!ts.isReturnStatement(first) || !first.expression || !ts.isIdentifier(first.expression))
        throw new Error("expected a name");
      return types.isInitialized(first.expression);
    });
    expect(initialized).toEqual([true, false]);
  });

  it("retains a library dispatcher even when another declaration follows it", () => {
    expect(reached("export const after = 1;", true)).toEqual([false, true, true]);
  });

  it("leaves a same-named declaration outside the dispatcher position unreachable", () => {
    expect(reached("export const after = 1;")).toEqual([false, false, false]);
  });
});
