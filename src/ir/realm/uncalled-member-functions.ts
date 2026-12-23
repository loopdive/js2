// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8688) The code no call of the source can reach by name: a function stored under a property name that the source
 * mentions nowhere outside that function (`{ createRealm: function () { … } }` in a program without `createRealm`).
 * A computed key can still reach it, so this is no proof. It only decides what a realm holds for that code: a read of
 * a built-in it does not hold aborts.
 */
import { ts } from "../../ts-api.js";

const isMemberFunction = (node: ts.Node): node is ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration =>
  ts.isMethodDeclaration(node)
    ? ts.isObjectLiteralExpression(node.parent)
    : (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && ts.isPropertyAssignment(node.parent);

const isName = (node: ts.Node): node is ts.Identifier | ts.StringLiteralLike =>
  ts.isIdentifier(node) || ts.isStringLiteralLike(node);

/** Whether a node of `sources` stands in a function described above. */
export function uncalledMemberCode(sources: readonly ts.SourceFile[]): (node: ts.Node) => boolean {
  let mentions: Map<string, ts.Node[]> | undefined;
  const mentionsOf = (name: string): readonly ts.Node[] => {
    if (!mentions) {
      const found = (mentions = new Map<string, ts.Node[]>());
      const visit = (node: ts.Node): void => {
        if (isName(node)) {
          const list = found.get(node.text);
          if (list) list.push(node);
          else found.set(node.text, [node]);
        }
        ts.forEachChild(node, visit);
      };
      sources.forEach(visit);
    }
    return mentions.get(name) ?? [];
  };
  const verdicts = new Map<ts.Node, boolean>();
  const uncalled = (fn: ts.Node): boolean => {
    const known = verdicts.get(fn);
    if (known !== undefined) return known;
    const key = ((ts.isMethodDeclaration(fn) ? fn : fn.parent) as ts.MethodDeclaration | ts.PropertyAssignment).name;
    const verdict =
      isName(key) &&
      mentionsOf(key.text).every(
        (mention) => mention === key || ts.findAncestor(mention, (node) => node === fn) !== undefined,
      );
    verdicts.set(fn, verdict);
    return verdict;
  };
  return (node) => ts.findAncestor(node, (parent) => isMemberFunction(parent) && uncalled(parent)) !== undefined;
}
