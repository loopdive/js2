// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10717) A node that opens no scope costs no set of names of its own.
import { queryObjects } from "node:v8";
import { expect, it } from "vitest";
import { resolvesBelowScript } from "../src/ir/analysis/ast-scope.js";
import { ts } from "../src/ts-api.js";

const sets = () => queryObjects(Set, { format: "count" }) as number;

it("holds a set for each scope with names only", () => {
  const depth = 300;
  const text = `{ let bound = 1; ${"(".repeat(depth)}bound + free${")".repeat(depth)}; }`;
  const file = ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = new Map<string, ts.Identifier>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) names.set(node.text, node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  const before = sets();
  expect(resolvesBelowScript(names.get("bound")!)).toBe(true);
  expect(resolvesBelowScript(names.get("free")!)).toBe(false);
  expect(sets() - before).toBeLessThan(10);
});
