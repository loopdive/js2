// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10400) A class can run without an explicit construction site, e.g. as a RegExp species.
 * Before trusting reachability, check how the program can get at the constructor.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { hasDynamicScope, isBindingSiteName } from "../../shared/binding-writes.js";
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

type Imported = ReadonlySet<ts.Node>;
const byProgram = new WeakMap<KnownTypes, { imported?: Imported; unused: Map<ts.ClassLikeDeclaration, boolean> }>();

/** The declarations that an import names, one index per program: it can even refer back to the file containing it. */
function importedBy(known: KnownTypes): Imported | undefined {
  const imported = new Set<ts.Node>();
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
        imported.add(declaration);
      }
    }
  }
  return imported;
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

const ordinary = (member: ts.ClassElement): boolean =>
  (isClassConstructor(member) || (api.isMethodDeclaration(member) && api.isIdentifier(member.name))) &&
  !member.modifiers &&
  !member.parameters.some((parameter) => parameter.modifiers);

function isUnused(node: ts.ClassLikeDeclaration, known: KnownTypes, imported: Imported): boolean {
  const name = classBinding(node, known);
  if (!name || node.heritageClauses || node.modifiers || !node.members.every(ordinary)) return false;
  const owner = known.flow.madeAt(node, "function");
  if (!owner?.origin.isOnlyOne() || owner.isHandedOut || owner.listed || owner.isReadUnderAny) return false;
  if (!api.isExternalModule(node.getSourceFile())) return false;
  if (imported.has(name.parent) || known.flow.functions.isEverReached(node)) return false;
  const names = node.name && node.name.text !== name.text ? [name, node.name] : [name];
  return names
    .flatMap((id) => referencesTo(id.text, id.getSourceFile()))
    .every((id) => isBindingSiteName(id) || api.isExportSpecifier(id.parent) || isInside(id, node));
}

/** Whether nothing but its own code gets at the class. */
export function isUnusedClass(node: ts.ClassLikeDeclaration, known: KnownTypes): boolean {
  if (!byProgram.has(known)) byProgram.set(known, { imported: importedBy(known), unused: new Map() });
  const { imported, unused } = byProgram.get(known)!;
  if (!imported) return false;
  if (!unused.has(node)) unused.set(node, isUnused(node, known, imported));
  return unused.get(node)!;
}
