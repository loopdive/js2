// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { standaloneSourceAnalysis } from "../src/compiler/prepared-source-analysis.js";
import { moduleTypes } from "../src/ir/functions/found-types.js";

function program(text: string) {
  const { sourceFiles, checker } = analyzeMultiSource(
    { "dep.js": text, "entry.js": 'import {read} from "./dep.js"; read();' },
    "entry.js",
    undefined,
    { ...standaloneSourceAnalysis(), allowJs: true, skipSemanticDiagnostics: true, indexedGlobals: true },
  );
  const source = sourceFiles.find((file) => file.fileName.endsWith("dep.js"))!;
  const vars = source.statements.flatMap((stmt) =>
    ts.isVariableStatement(stmt) ? [...stmt.declarationList.declarations] : [],
  );
  const names: ts.Identifier[] = [];
  function collect(node: ts.Node): void {
    if (ts.isIdentifier(node) && node.text === "x" && ts.isReturnStatement(node.parent)) names.push(node);
    ts.forEachChild(node, collect);
  }
  collect(source);
  const analyze = vi.fn(() => undefined);
  return { checker, vars, names, analyze, types: moduleTypes(source, checker, analyze) };
}

it("proves private lexical declarations and reads before asking for the file flow", () => {
  const { checker, vars, names, analyze, types } = program(
    "let x=1; const yes=true; export function read(){return x;}",
  );
  expect(types.ofDeclaration(vars[0]!)).toBe("number");
  expect(types.ofDeclaration(vars[1]!)).toBe("boolean");
  expect(types.ofValue(names[0]!)).toBe("number");
  expect(analyze).not.toHaveBeenCalled();
  expect(checker.getTypeAtLocation(names[0]!).flags & ts.TypeFlags.Number).toBeTruthy();
});

it("keeps the identity of a shadowing parameter and remembers an unsuccessful flow", () => {
  const { vars, names, analyze, types } = program(
    "let x=1; export function read(){return x;} function shadow(x){return x;}",
  );
  expect(types.ofValue(names[0]!)).toBe("number");
  expect(types.ofValue(names[1]!)).toBeUndefined();
  expect(types.ofValue(names[1]!)).toBeUndefined();
  expect(types.ofDeclaration(vars[0]!)).toBe("number");
  expect(analyze).toHaveBeenCalledTimes(1);
});

it.each([
  "x='text';",
  "x++;",
  "x ||= false;",
  "[x]=values;",
  "({x}=obj);",
  "for(x of values){}",
  "for(x in obj){}",
  "function change(arg=(x='text')){var x;}",
  "eval('x=false');",
  "export {x as answer};",
])("keeps the flow for %s", (code) => {
  const { vars, names, analyze, types } = program(
    "let x=1; const stable=2; " + code + " export function read(){return x;}",
  );
  expect(types.ofDeclaration(vars[0]!)).toBeUndefined();
  expect(types.ofValue(names[0]!)).toBeUndefined();
  expect(analyze).toHaveBeenCalledTimes(1);
});

it.each(["export let x=1;", "var x=1;", "let x=read();", "let x;", "let x=other;"])("does not claim %s", (code) => {
  const { vars, names, types } = program(code + " export function read(){return x;}");
  expect(types.ofDeclaration(vars[0]!)).toBeUndefined();
  expect(types.ofValue(names[0]!)).toBeUndefined();
});
