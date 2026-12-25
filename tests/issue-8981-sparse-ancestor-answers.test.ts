// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8981 — the ancestor walks of the early errors store few answers, and answer as a full walk does, whatever order the
// nodes are asked in.
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
  isInsideAsyncFunction,
  isInsideClassStaticBlock,
  isInsideGeneratorFunction,
  isStrictMode,
} from "../src/compiler/early-errors/predicates.js";

const DEEP = `${"(".repeat(20)}x${")".repeat(20)}`;
const SOURCE = `
var a = ${DEEP};
function sloppy() { return ${DEEP}; }
function strict() { "use strict"; return function () { return ${DEEP}; }; }
class C { m() { return ${DEEP}; } static { ${DEEP}; } }
async function f() { return ${DEEP}; }
function* g() { return ${DEEP}; }
`;

const nodesOf = (source: ts.SourceFile): ts.Node[] => {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return nodes;
};

const under = (node: ts.Node, holds: (ancestor: ts.Node) => boolean): boolean =>
  ts.findAncestor(node, holds) !== undefined;
const named = (name: string) => (node: ts.Node) =>
  (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name;

describe("#8981 — sparse answers of the early errors' ancestor walks", () => {
  it.each([
    ["outermost first", (nodes: ts.Node[]) => nodes],
    ["innermost first", (nodes: ts.Node[]) => nodes.reverse()],
  ])("answer as a full walk: %s", (_, order) => {
    const nodes = order(nodesOf(ts.createSourceFile("a.js", SOURCE, ts.ScriptTarget.Latest, true)));
    for (const round of ["first", "repeated"])
      for (const node of nodes) {
        const strict = under(node, named("strict")) || under(node, named("C"));
        expect(isStrictMode(node), `${round} ${node.getText()}`).toBe(strict);
        if (!ts.isIdentifier(node) || node.text !== "x") continue;
        expect(isInsideClassStaticBlock(node)).toBe(under(node, ts.isClassStaticBlockDeclaration));
        expect(isInsideAsyncFunction(node)).toBe(under(node, named("f")));
        expect(isInsideGeneratorFunction(node)).toBe(under(node, named("g")));
      }
  });

  it("stores no answer per element of a long list, at any depth", () => {
    const stores = vi.spyOn(WeakMap.prototype, "set");
    for (let depth = 0; depth < 9; depth++) {
      const list = `[${"1,".repeat(1000)}]`;
      const text = `var a = ${"[".repeat(depth)}${list}${"]".repeat(depth)};`;
      const nodes = nodesOf(ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true));
      stores.mockClear();
      nodes.forEach(isStrictMode);
      expect(stores.mock.calls.length, `depth ${depth}`).toBeLessThan(10);
    }
    stores.mockRestore();
  });
});
