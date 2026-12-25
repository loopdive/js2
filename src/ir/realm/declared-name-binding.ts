// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a declaration binds its name to, and whether it can introduce a global binding: the questions
 * `builtin-global-binding.ts`'s walk over the sources asks of a declared name (`name-writes.ts` has those of a written
 * one). Syntax only; no checker.
 */
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { opensVarScope } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import { type CallsInSight, passedArguments } from "../functions/calls-in-sight.js";
import type { NameBinding } from "./realm-member-writes.js";

const FRESH: NameBinding = { kind: "fresh" };
export const ANY: NameBinding = { kind: "any" };

/**
 * The declarations whose `name` binds no value: a member key, a type, an export name, a meta property. Soundness rests
 * on one invariant: the list never holds a kind that binds a value. A kind missing from it only costs precision (its
 * name records `any`); a value-binding kind added to it would let that name hold a value the scan never sees. An enum
 * member is not listed: inside its enum's body it is a bare-name binding (`enum E { A = …, B = o[A] }`). In
 * `tests/issue-7350-slice1-expando-escape.test.ts`, the #7628 stop rows of an enum, an enum member, a namespace and
 * `import p = require(…)` fail when their kind is listed here (the guard of the invariant), and the CTL row of an
 * interface and a type alias fails when those leave it (the list's precision).
 */
const BINDS_NO_VALUE: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.ShorthandPropertyAssignment,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.TypeParameter,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ExportSpecifier,
  ts.SyntaxKind.NamespaceExport,
  ts.SyntaxKind.MetaProperty,
  ts.SyntaxKind.JsxAttribute,
  ts.SyntaxKind.ImportAttribute,
]);

/** A variable of a for-in / for-of head: it holds the loop's values, whatever its (Annex B) initializer. */
function isLoopHeadVariable(declaration: ts.VariableDeclaration): boolean {
  const list = declaration.parent;
  return (ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent)) && list.parent.initializer === list;
}

/**
 * The binding `name` declares, or `undefined` when it declares none. A function or class name is `fresh`, a variable
 * with an initializer outside a loop head stores it, (#8968) a parameter holds what `calls` pass where they are all in
 * sight, and every other declaration (a pattern element, a `catch` variable, an import, an enum, a namespace, …) may
 * hold any value.
 */
export function declaredBinding(name: ts.Identifier, calls: CallsInSight): NameBinding | undefined {
  const declaration = name.parent;
  if (!("name" in declaration) || declaration.name !== name || BINDS_NO_VALUE.has(declaration.kind)) return undefined;
  if (ts.isFunctionDeclaration(declaration) || ts.isFunctionExpression(declaration))
    return { kind: "fresh", fn: declaration };
  if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) return FRESH;
  if (ts.isParameter(declaration)) {
    const values = passedArguments(declaration, calls);
    return values ? { kind: "values", values } : ANY;
  }
  if (ts.isVariableDeclaration(declaration) && declaration.initializer && !isLoopHeadVariable(declaration))
    return { kind: "initializer", value: declaration.initializer };
  return ANY;
}

/** A declared name can still affect value analysis without introducing a global binding. A declaration inside a
 * function or static block never does; a function declaration's own name is bound in its parent, so the walk starts
 * there. In a Script, a block-scoped declaration has a lexical home in its block, loop head or catch, a function or class
 * expression binds its name only inside itself, and an Annex B block function enters the variable environment only
 * through an effective var copy. */
export function mayIntroduceGlobal(name: ts.Identifier): boolean {
  const declaration = name.parent;
  if (ts.findAncestor(declaration.parent, opensVarScope)) return false;
  if (ts.isFunctionExpression(declaration) || ts.isClassExpression(declaration)) return false;
  if (ts.isFunctionDeclaration(declaration))
    return !annexBBlockFunctions(name.getSourceFile()).some((fn) => fn.declaration === declaration && !fn.writesVar);
  if (ts.isClassDeclaration(declaration)) return ts.isSourceFile(declaration.parent);
  let binding: ts.Node = declaration;
  while (ts.isBindingElement(binding) || ts.isArrayBindingPattern(binding) || ts.isObjectBindingPattern(binding))
    binding = binding.parent;
  if (!ts.isVariableDeclaration(binding)) return true;
  if (ts.isCatchClause(binding.parent)) return false;
  const list = binding.parent;
  return (
    !(list.flags & ts.NodeFlags.BlockScoped) ||
    (ts.isVariableStatement(list.parent) && ts.isSourceFile(list.parent.parent))
  );
}
