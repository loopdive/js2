// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The reads of a class declaration's binding, and what they ask of its home on the Prepared whole-program path (#8825):
 *
 * - a module initializer that evaluates the definition, also where the source holds no other statement to run
 *   ({@link classesEvaluatedAlone});
 * - a TDZ slot, where a read may run before the definition did ({@link readBeforeDefinition}). A read in the class's own
 *   source is found by symbol. One in another source runs through an import, so it can only come first where the module
 *   imports itself or a reader may run before its imports (`ModuleExports.mayRunBeforeItsImports`).
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol, isNonReferenceName, isTypePosition } from "../../shared/binding-writes.js";
import {
  classHeritage,
  evaluatedKey,
  isClassDefinition,
  isErasedField,
  isTopLevelClass,
} from "../../shared/class-syntax.js";
import { isMetaPropertyName } from "../../shared/new-target-reads.js";
import { partOf } from "../realm-library/program-parts.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { localExportSpecifiers } from "../modules/module-init-plan.js";

/**
 * The reads of `symbol` under `root` but `exclude` (its declaring name). The `target` of a `new.target` is no read of the
 * class, though the checker resolves it to the enclosing one.
 */
export function symbolReads(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  root: ts.Node,
  exclude: ts.Identifier,
): ts.Identifier[] {
  const reads: ts.Identifier[] = [];
  const visit = (child: ts.Node): void => {
    if (
      ts.isIdentifier(child) &&
      child !== exclude &&
      !isTypePosition(child) &&
      !isNonReferenceName(child) &&
      !isMetaPropertyName(child) &&
      checker.getSymbolAtLocation(child) === symbol
    )
      reads.push(child);
    ts.forEachChild(child, visit);
  };
  visit(root);
  return reads;
}

/** The reads of a class declaration's binding in its own source, but through an import of itself. */
export function declaredClassReads(checker: ts.TypeChecker, node: ts.ClassDeclaration): ts.Identifier[] {
  const { name } = node;
  return name ? symbolReads(checker, checker.getSymbolAtLocation(name), node.getSourceFile(), name) : [];
}

/**
 * A read of a class's name that runs after its definition. Inside the class's own body, every read does (its code runs
 * only once the class exists) except (#8159) one in a computed key or (#8167) the heritage, which the definition
 * itself evaluates. Outside the body (a declaration's binding), a read does when it is in a later statement of the
 * declaration's own statement list (#8329: a block's or a function's as a script's) and not inside a function
 * declaration, which hoisting may call earlier.
 */
export function readsAfterDefinition(read: ts.Node, definition: ts.ClassLikeDeclaration): boolean {
  if (ts.findAncestor(read, (ancestor) => ancestor === definition))
    return ![...definition.members.map((member) => member.name), ...(definition.heritageClauses ?? [])].some(
      (evaluated) =>
        evaluated &&
        (ts.isComputedPropertyName(evaluated) || ts.isHeritageClause(evaluated)) &&
        ts.findAncestor(read, (ancestor) => ancestor === evaluated),
    );
  const hoisted = ts.findAncestor(
    read,
    (ancestor) => ancestor === definition.parent || ts.isFunctionDeclaration(ancestor),
  );
  return hoisted === definition.parent && read.pos >= definition.end;
}

/**
 * Whether `read` reads the name of a top-level class from inside the class, once its definition evaluated the heritage
 * and the keys: the inner binding (§15.7.14 step 27), which static elements read while the module's binding is still in
 * its TDZ. An import of the class's own module names the module's binding, inside the class too.
 */
export function readsInnerClassName(checker: ts.TypeChecker, read: ts.Identifier, declaration: ts.Node): boolean {
  return (
    isTopLevelClass(declaration) &&
    ts.findAncestor(read, (ancestor) => ancestor === declaration) !== undefined &&
    readsAfterDefinition(read, declaration) &&
    !((identifierValueSymbol(checker, read)?.flags ?? 0) & ts.SymbolFlags.Alias)
  );
}

/** Whether `node`'s module exports it: `export class`, `export { C }` or `export default C`. */
export function exportsClass(checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): boolean {
  if (!ts.isClassDeclaration(node) || !ts.isSourceFile(node.parent)) return false;
  if (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) return true;
  const symbol = node.name && checker.getSymbolAtLocation(node.name);
  return node.parent.statements.some((statement) =>
    ts.isExportAssignment(statement)
      ? checker.getSymbolAtLocation(statement.expression) === symbol
      : localExportSpecifiers(statement)?.some(
          ({ element }) => checker.getExportSpecifierLocalTargetSymbol(element) === symbol,
        ),
  );
}

/**
 * Whether ClassDefinitionEvaluation runs a heritage or a key's expression. The inventory gives static elements their
 * module initializer itself.
 */
const evaluatesExpressions = (node: ts.ClassDeclaration): boolean =>
  classHeritage(node) !== undefined ||
  node.members.some(
    (member) =>
      member.name &&
      evaluatedKey(member.name) !== undefined &&
      !(ts.isPropertyDeclaration(member) && isErasedField(member)),
  );

/**
 * The first class declaration of a source that its module initializer has to evaluate, whatever else the source runs:
 * one whose value may be read (in a program of several sources, any) or is exported, or whose definition runs code.
 */
export function classesEvaluatedAlone({
  checker,
  sourceFiles,
}: {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
}): (source: ts.SourceFile) => ts.ClassDeclaration | undefined {
  const evaluated = (statement: ts.Statement): statement is ts.ClassDeclaration =>
    ts.isClassDeclaration(statement) &&
    isClassDefinition(statement) &&
    (partOf(sourceFiles, statement).length > 1 ||
      exportsClass(checker, statement) ||
      evaluatesExpressions(statement) ||
      declaredClassReads(checker, statement).length > 0);
  return (source) => source.statements.find(evaluated);
}

/** Whether a read of a top-level class declaration's binding may run before its statement initialized the binding. */
export function readBeforeDefinition(
  checker: ts.TypeChecker,
  moduleExports: ModuleExports,
  node: ts.ClassDeclaration,
): boolean {
  const source = node.getSourceFile();
  return (
    moduleExports.importsItself(source) ||
    moduleExports.mayRunBeforeItsImports(source) ||
    declaredClassReads(checker, node).some((read) => !readsAfterDefinition(read, node))
  );
}
