// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { references } from "../scripts/check-compiler-boundaries.mjs";

const ownerPath = "src/shared/contracts/linear-memory-layout.ts";
const ownerText = () => readFileSync(new URL(`../${ownerPath}`, import.meta.url), "utf8");
const sourceFile = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);

describe("#6865 — shared Linear byte geometry contract", () => {
  it("has a nonempty shared source owner that refers to nothing, and the plan asks it for its ids", () => {
    const text = ownerText();
    const tree = sourceFile(ownerPath, text);
    expect(tree.statements.length).toBeGreaterThan(10);
    expect(references(tree, {})).toEqual([]);
    const plannerText = readFileSync(new URL("../src/ir/analysis/linear-memory-plan.ts", import.meta.url), "utf8");
    const plannerTree = sourceFile("linear-memory-plan.ts", plannerText);
    const idAdapter = plannerTree.statements.find(
      (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === "linearVectorLayoutId",
    );
    expect(idAdapter?.body?.statements.map((node) => node.getText(plannerTree))).toEqual([
      "return linearVectorLayoutIdForElementKey(linearIrTypeKey(element));",
    ]);
  });

  it("detects injected forbidden IR value and type references with the repository parser", () => {
    const genuine = ownerText();
    expect(references(sourceFile(ownerPath, genuine), {})).toEqual([]);
    const valueControl = references(
      sourceFile(ownerPath, 'import { irVal } from "../../ir/core/types.js";\n' + genuine),
      {},
    );
    expect(valueControl).toHaveLength(1);
    expect(valueControl[0]).toMatchObject({ specifier: "../../ir/core/types.js", syntax: "import", typeOnly: false });
    const typeControl = references(
      sourceFile(ownerPath, 'export type { IrType } from "../../ir/core/types.js";\n' + genuine),
      {},
    );
    expect(typeControl).toHaveLength(1);
    expect(typeControl[0]).toMatchObject({
      specifier: "../../ir/core/types.js",
      syntax: "export-from",
      typeOnly: true,
    });
  });
});
