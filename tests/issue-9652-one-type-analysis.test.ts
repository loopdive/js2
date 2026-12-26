// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9652) The object flow of a program runs once: what it finds before the final checker serves the sealed classes too. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { takeTypesOfProgram, typesOfProgram } from "../src/ir/analysis/object-flow/known-types.js";
import { onlyModule } from "../src/ir/analysis/object-flow/program-modules.js";
import { ts } from "../src/ts-api.js";

const SOURCE = `
  function twice(v) { return v * 2; }
  function area(box) { return twice(box.w) * box.h; }
  export function run() { return area({ w: 3, h: 4 }); }`;

const analyzed = (goal = {}) =>
  analyzeMultiSource({ "main.js": SOURCE }, "main.js", undefined, { allowJs: true, ...standaloneSourceAnalysis(goal) });

/** `v: number` for each parameter that has a type for the final checker. */
const typedParameters = (goal = {}): string[] =>
  analyzed(goal).entryFile.statements.flatMap((each) =>
    ts.isFunctionDeclaration(each)
      ? each.parameters.flatMap(({ name, type }) =>
          type ? [`${(name as ts.Identifier).text}: ${ts.SyntaxKind[type.kind]}`] : [],
        )
      : [],
  );

describe("#9652: one analysis of the types of a program", () => {
  it("hands over what it found before the final checker, once", () => {
    const { entryFile } = analyzed();
    const { types: known } = takeTypesOfProgram(onlyModule(entryFile), entryFile, false)!;
    const area = entryFile.statements.find((each) => ts.isFunctionDeclaration(each) && each.name?.text === "area");
    expect([...known!.declared(area as ts.FunctionDeclaration).types]).toEqual(["number"]);
    expect(takeTypesOfProgram(onlyModule(entryFile), entryFile, false)).toBeUndefined();
  });

  it("does not serve a program that it was not made for", () => {
    const { entryFile, checker } = analyzed({ isScript: true });
    expect(takeTypesOfProgram(onlyModule(entryFile), entryFile, false)).toBeUndefined();
    typesOfProgram(entryFile, checker, {});
    const other = analyzed().entryFile;
    const both = { ...onlyModule(entryFile), sources: new Set([entryFile, other]) };
    expect(takeTypesOfProgram(both, entryFile, false)).toBeUndefined();
  });

  it("keeps in mind that it gave up on a program with too many calls", () => {
    const { entryFile, checker } = analyzed();
    expect(typesOfProgram(entryFile, checker, { mostCalls: 0 })).toBeUndefined();
    expect(takeTypesOfProgram(onlyModule(entryFile), entryFile, false)).toMatchObject({ types: undefined });
  });

  it("proves nothing from objects where keys are guarded or others share the realm", () => {
    expect(typedParameters()).toEqual(["v: NumberKeyword"]);
    expect(typedParameters({ guardsKeys: true })).toEqual([]);
    expect(typedParameters({ sharesRealm: true })).toEqual([]);
  });
});
