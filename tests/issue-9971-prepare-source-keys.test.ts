// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { appendLiftedSourceProvenance } from "../src/ir/prepared-program/program-source-units.js";
import { ts } from "../src/ts-api.js";
import { withWrittenForms } from "../src/test262/prepared-inlined-evals.js";

it("rewrites the original project keys and records edits by the checker's file names", () => {
  const relative = "./source/../c.ts";
  const url = "file:///aux%20dir/a.ts";
  const files = {
    [relative]: "export class C { accessor n = 1; }",
    "other.ts": "export const n = 1;",
    [url]: "export class A { accessor k = 9; }",
  };
  const options = { allowJs: true, skipSemanticDiagnostics: true, target: "standalone", ir: true } as const;
  const analyze = (text: Record<string, string>) => analyzeMultiSource(text, "c.ts", undefined, options);
  const graph = withWrittenForms(files, analyze(files), analyze, options, new Set());
  expect(Object.keys(graph.files)).toEqual(Object.keys(files));
  expect(graph.files["other.ts"]).toBe(files["other.ts"]);
  for (const [path, original] of [
    ["c.ts", relative],
    ["aux dir/a.ts", url],
  ] as const) {
    expect(graph.files[original]).not.toContain("accessor ");
    expect(graph.writtenOver.get(path)?.source).toBe(files[original]);
  }
});

it("still rejects a lifted source with a different parent, ordinal or source", () => {
  const file = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const inventory = buildIrUnitInventory([
    file("a.ts", "function outer() { return () => 1; }"),
    file("b.ts", "function other() { return 2; }"),
  ]);
  const { unitByUnitId } = buildIrPlanningIdentityContext(inventory);
  const parent = inventory.terminalUnits.find((unit) => unit.displayName === "outer")!;
  const other = inventory.terminalUnits.find((unit) => unit.displayName === "other")!;
  const child = inventory.allUnits.find((unit) => unit.lexicalOwnerId === parent.id)!;
  const record = {
    id: child.id,
    parentId: parent.id,
    ordinal: child.ordinal,
    role: "lifted-closure",
    sourceUnit: true,
  } as const;
  appendLiftedSourceProvenance([record], unitByUnitId, parent, []);
  const failure = /contradicts the original inventory/;
  expect(() => appendLiftedSourceProvenance([record], new Map(), parent, [])).toThrow(failure);
  expect(() => appendLiftedSourceProvenance([record], unitByUnitId, other, [])).toThrow(failure);
  expect(() => appendLiftedSourceProvenance([{ ...record, parentId: other.id }], unitByUnitId, parent, [])).toThrow(
    failure,
  );
  expect(() =>
    appendLiftedSourceProvenance([{ ...record, ordinal: child.ordinal + 1 }], unitByUnitId, parent, []),
  ).toThrow(failure);
});
