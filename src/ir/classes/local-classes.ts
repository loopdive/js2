// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10400) A class can run without an explicit construction site, e.g. as a RegExp species.
 * Before trusting reachability, check how the program can get at the constructor.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { hasDynamicScope, isBindingSiteName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { referencesTo } from "../../shared/callee-name-index.js";
import { isClassConstructor, isTopLevelClass } from "../../shared/class-syntax.js";
import {
  sourceDirectEvalCallees,
  sourceNamesMember,
  sourceSpellsName,
} from "../../shared/intrinsic-prototype-writes.js";
import {
  declarationListKind,
  isResourceDeclarationList,
  isTopLevelStatementList,
} from "../../shared/var-declaration-lists.js";
import { isInside } from "../analysis/loop-shape.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";

type Use = "unused" | "direct" | "general";
type Aliases = Map<ts.Node, ts.Identifier[]>;
const byProgram = new WeakMap<KnownTypes, { imports?: Aliases; uses: Map<ts.ClassLikeDeclaration, Use> }>();

/** One index per program. An import can even refer back to the file containing it. */
function importsOf(known: KnownTypes): Aliases | undefined {
  const aliases: Aliases = new Map();
  for (const file of known.sources) {
    if (hasDynamicScope(file) || sourceDirectEvalCallees(file).length) return undefined;
    // Access through a prototype or a destructuring pattern bypasses the names of the class.
    if (sourceNamesMember(file, "constructor") || sourceSpellsName(file, "constructor")) return undefined;
    for (const statement of file.statements) {
      if (!api.isImportDeclaration(statement) || !statement.importClause) continue;
      const { name, namedBindings } = statement.importClause;
      const names = name ? [name] : [];
      if (namedBindings) {
        if (!api.isNamedImports(namedBindings)) return undefined;
        for (const binding of namedBindings.elements) names.push(binding.name);
      }
      for (const id of names) {
        const declaration = known.declarationOf(id);
        if (!declaration) return undefined;
        const others = aliases.get(declaration) ?? [];
        others.push(id);
        aliases.set(declaration, others);
      }
    }
  }
  return aliases;
}

/** Only `const` and a single store to a top-level `var` give an expression its own stable binding. */
function classBinding(node: ts.ClassLikeDeclaration, known: KnownTypes): ts.Identifier | undefined {
  if (isTopLevelClass(node)) return node.name;
  const { parent } = node;
  if (!api.isVariableDeclaration(parent) || !api.isIdentifier(parent.name)) return undefined;
  const list = parent.parent;
  if (!api.isVariableDeclarationList(list) || !isTopLevelStatementList(list) || isResourceDeclarationList(list))
    return undefined;
  const kind = declarationListKind(list);
  return kind === "const" || (kind === "var" && known.onlyValue(parent.name) === node) ? parent.name : undefined;
}

const makesInstance = (name: ts.Identifier): boolean =>
  api.isNewExpression(name.parent) && name.parent.expression === name;

/** Follow just one parameter of an immediately invoked arrow, and only to direct `new` expressions. */
function onlyConstructs(name: ts.Identifier): boolean {
  const { parent } = name;
  if (makesInstance(name) || api.isTypeOfExpression(parent)) return true;
  if (api.isBinaryExpression(parent))
    return parent.right === name && parent.operatorToken.kind === api.SyntaxKind.InstanceOfKeyword;
  if (!api.isCallExpression(parent) || parent.arguments.some(api.isSpreadElement)) return false;
  const fn = skipOuterExpressions(parent.expression);
  if (!api.isArrowFunction(fn)) return false;
  const parameter = fn.parameters[parent.arguments.indexOf(name)];
  if (!parameter || !api.isIdentifier(parameter.name) || parameter.dotDotDotToken) return false;
  const uses = referencesTo(parameter.name.text, fn.getSourceFile()).filter((id) => isInside(id, fn));
  return uses.length > 0 && uses.every(makesInstance);
}

const ordinary = (member: ts.ClassElement): boolean =>
  (isClassConstructor(member) || (api.isMethodDeclaration(member) && api.isIdentifier(member.name))) &&
  !member.modifiers &&
  !member.parameters.some((parameter) => parameter.modifiers);

function classify(node: ts.ClassLikeDeclaration, known: KnownTypes, imports: Aliases): Use {
  const name = classBinding(node, known);
  if (!name || node.heritageClauses || node.modifiers || !node.members.every(ordinary)) return "general";
  const owner = known.flow.madeAt(node, "function");
  if (!owner?.origin.isOnlyOne() || owner.isHandedOut || owner.listed || owner.isReadUnderAny) return "general";
  if (!api.isExternalModule(node.getSourceFile())) return "general";
  const aliases = imports.get(name.parent) ?? [];
  const names = [name, ...aliases];
  if (node.name && node.name.text !== name.text) names.push(node.name);
  const uses = names
    .flatMap((id) => referencesTo(id.text, id.getSourceFile()))
    .filter((id) => !isBindingSiteName(id) && !api.isExportSpecifier(id.parent));
  if (!aliases.length && !known.flow.functions.isEverReached(node) && uses.every((id) => isInside(id, node)))
    return "unused";
  return uses.every(onlyConstructs) ? "direct" : "general";
}

export function useOfClass(node: ts.ClassLikeDeclaration, known: KnownTypes): Use {
  if (!byProgram.has(known)) byProgram.set(known, { imports: importsOf(known), uses: new Map() });
  const { imports, uses } = byProgram.get(known)!;
  if (!imports) return "general";
  if (!uses.has(node)) uses.set(node, classify(node, known, imports));
  return uses.get(node)!;
}
