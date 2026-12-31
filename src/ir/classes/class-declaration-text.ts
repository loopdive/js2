// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9733) A class declaration has two bindings of its name (§15.7.14): the one of the block, which code may write, and
 * the constant one that the class sees. A declaration of the value path has one home for both, so where the program
 * writes the first and the class reads the second, `class C { … }` is written as `let C = class C { … };`, which has two.
 * Not written, and refused by name later: an exported class, one with a decorator, which reads the first binding, and
 * one of TypeScript, whose name is a type too.
 */
import { hasDecorators } from "../../shared/class-syntax.js";
import { nodesOf } from "../../shared/syntax-nodes.js";
import { insertion, type TextEdit } from "../../shared/written-over-source.js";
import { ts } from "../../ts-api.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { innerNameReads } from "./class-binding-reads.js";

export function classDeclarationEdits(file: ts.SourceFile, checker: ts.TypeChecker): readonly TextEdit[] {
  if (!(file.flags & ts.NodeFlags.JavaScriptFile)) return [];
  const sharesHome = (node: ts.ClassDeclaration): boolean =>
    node.name !== undefined &&
    !node.modifiers?.length &&
    !hasDecorators(node) &&
    innerNameReads(checker, node).length > 0 &&
    preparedBindingRewritten(checker, node.name);
  return nodesOf(file, ts.isClassDeclaration)
    .filter(sharesHome)
    .flatMap((node) => [insertion(node.getStart(), `let ${node.name!.text} = `), insertion(node.end, ";")]);
}
