// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The reads of a class declaration's binding, and what they ask of its home on the Prepared whole-program path (#8825):
 *
 * - a module initializer that evaluates the definition, also where the source holds no other statement to run
 *   ({@link classesEvaluatedAlone});
 * - a TDZ slot, where a read may run before the definition did ({@link readBeforeDefinition}). A read in the class's own
 *   source is found by symbol. One in another source runs through an import (`ModuleExports.importsMayReadEarly`).
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol, isTypePosition } from "../../shared/binding-writes.js";
import { referencesTo } from "../../shared/callee-name-index.js";
import {
  classDefinitionParts,
  classHeritage,
  evaluatedKey,
  hasDecorators,
  isClassDefinition,
  isErasedField,
  isTopLevelClass,
} from "../../shared/class-syntax.js";
import { isDescendantOf } from "../../shared/identifier-positions.js";
import { isMetaPropertyName } from "../../shared/new-target-reads.js";
import { partOf } from "../realm-library/program-parts.js";
import type { ModuleExports } from "../modules/module-export-resolution.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { localExportSpecifiers } from "../modules/module-init-plan.js";

/**
 * The reads of the binding `name` declares, under `root` in document order. A read bears the binding's own name (an alias
 * is a symbol of its own), so the file's name index finds the candidates (#9174). The `target` of a `new.target` is no
 * read of the class, though the checker resolves it to the enclosing one.
 */
export function bindingReadsUnder(checker: ts.TypeChecker, name: ts.Identifier, root: ts.Node): ts.Identifier[] {
  const symbol = checker.getSymbolAtLocation(name);
  return referencesTo(name.text, name.getSourceFile()).filter(
    (candidate) =>
      candidate !== name &&
      candidate.pos >= root.pos &&
      candidate.end <= root.end &&
      !isTypePosition(candidate) &&
      !isMetaPropertyName(candidate) &&
      checker.getSymbolAtLocation(candidate) === symbol,
  );
}

/** The reads of a class declaration's binding in its own source, but through an import of itself. */
export function declaredClassReads(checker: ts.TypeChecker, node: ts.ClassDeclaration): ts.Identifier[] {
  return node.name ? bindingReadsUnder(checker, node.name, node.getSourceFile()) : [];
}

/** The reads of a class's name inside the class. */
export const innerNameReads = (checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): ts.Identifier[] =>
  node.name ? bindingReadsUnder(checker, node.name, node) : [];

/**
 * (#9735) Whether the name inside the class (§15.7.14 step 3), which keeps the class, needs a binding of its own: the
 * class reads it, and the program writes the declaration's.
 */
export const keepsInnerName = (checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): boolean =>
  ts.isClassDeclaration(node) &&
  node.name !== undefined &&
  innerNameReads(checker, node).length > 0 &&
  preparedBindingRewritten(checker, node.name);

/**
 * A read of a class's name that runs after its definition. Inside the class's own body, every read does (its code runs
 * only once the class exists) except (#8159) one in a computed key, (#8167) the heritage or (#9161) a decorator, which
 * the definition itself evaluates. Outside the body (a top-level declaration's binding), a read does when it is in a
 * later statement of the script and not inside a function declaration, which hoisting may call earlier.
 */
export function readsAfterDefinition(read: ts.Node, definition: ts.ClassLikeDeclaration): boolean {
  if (isDescendantOf(read, definition))
    return !classDefinitionParts(definition).some((part) => isDescendantOf(read, part));
  const hoisted = ts.findAncestor(
    read,
    (ancestor) => ancestor === definition.parent || ts.isFunctionDeclaration(ancestor),
  );
  return hoisted === definition.parent && read.pos >= definition.end;
}

/**
 * (#9182) Whether code of the class may read its own name before the definition initialized it: a part the definition
 * evaluates, or any code in a class with a decorator, which may call the elements it is given.
 */
export const namesItselfEarly = (checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): boolean =>
  innerNameReads(checker, node).some((read) => hasDecorators(node) || !readsAfterDefinition(read, node));

/**
 * Whether `read` reads the name of a top-level class from inside the class, once its definition evaluated the heritage
 * and the keys: the inner binding (§15.7.14 step 27), which static elements read while the module's binding is still in
 * its TDZ. An import of the class's own module names the module's binding, inside the class too.
 */
export function readsInnerClassName(checker: ts.TypeChecker, read: ts.Identifier, declaration: ts.Node): boolean {
  return (
    isTopLevelClass(declaration) &&
    isDescendantOf(read, declaration) &&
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
 * Whether ClassDefinitionEvaluation runs a heritage's, a decorator's or a key's expression. The inventory gives static
 * elements their module initializer itself.
 */
const evaluatesExpressions = (node: ts.ClassDeclaration): boolean =>
  classHeritage(node) !== undefined ||
  hasDecorators(node) ||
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
    moduleExports.importsMayReadEarly(source) ||
    declaredClassReads(checker, node).some((read) => !readsAfterDefinition(read, node))
  );
}
