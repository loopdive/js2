// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../ts-api.js";
import { isClassDefinition } from "../shared/class-syntax.js";
import { identifierValueSymbol } from "../shared/binding-writes.js";
import { IrUnsupportedError } from "./outcomes.js";
import type { IrPlanningDiagnosticOwner, IrPlanningIdentityContext } from "./planning-identity.js";

/** (#3142) The synthetic claim-unit name for the module-level statement list. */
export const MODULE_INIT_UNIT_NAME = "<module-init>";

/** Collect the runtime top-level statements routed into legacy `__module_init`. */
export function collectModuleInitPopulation(sourceFile: ts.SourceFile): ts.Statement[] {
  const population: ts.Statement[] = [];
  for (const stmt of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isImportDeclaration(stmt) ||
      ts.isImportEqualsDeclaration(stmt) ||
      ts.isExportDeclaration(stmt) ||
      ts.isExportAssignment(stmt) ||
      ts.isEmptyStatement(stmt)
    ) {
      continue;
    }
    population.push(stmt);
  }
  return population;
}

/**
 * (#7840) The Prepared whole-program path's module-init population of each source: the identity's
 * (`collectModuleInitPopulation`'s) and, in source order among its statements, each class declaration with code, whose
 * definition and binding initialization that path evaluates at its statement (`class-values.ts`), and (#8093) each
 * `export default <expression>` with a `*default*` home (one of `declarationValues`), evaluated at its statement
 * (§16.2.3.7). Computed once: the direct-call plans, the startup proof and the lowering walk the same statements. The
 * ordinary pipeline keeps the shared population: its class lowering evaluates no class statement, and its
 * `export default` snapshot cell is legacy's.
 */
export function preparedModuleInitPopulations(
  { moduleInitPopulationBySourceFile }: Pick<IrPlanningIdentityContext, "moduleInitPopulationBySourceFile">,
  declarationValues: readonly ts.Node[],
): ReadonlyMap<ts.SourceFile, readonly ts.Statement[]> {
  const homes = new Set(declarationValues);
  return new Map(
    [...moduleInitPopulationBySourceFile].map(([sourceFile, population]) => {
      const shared = new Set(population);
      const statements = sourceFile.statements.filter(
        (statement) =>
          shared.has(statement) ||
          (isClassDefinition(statement) && ts.isClassDeclaration(statement)) ||
          (ts.isExportAssignment(statement) && homes.has(statement)),
      );
      return [sourceFile, statements];
    }),
  );
}

/**
 * (#8093) `export default <expression>` (not TypeScript's `export =`) the module-init can evaluate: one that defines no
 * function or class (identity owns their code under the statement's own support unit, not under the module-init) and
 * awaits nothing (the module-init has no top-level await).
 */
export function isModuleInitDefaultExport(statement: ts.Statement): statement is ts.ExportAssignment {
  const outsideModuleInit = (node: ts.Node): boolean =>
    ts.isFunctionLike(node) ||
    ts.isClassLike(node) ||
    ts.isAwaitExpression(node) ||
    ts.forEachChild(node, (child) => outsideModuleInit(child) || undefined) === true;
  return ts.isExportAssignment(statement) && !statement.isExportEquals && !outsideModuleInit(statement.expression);
}

/**
 * (#8093) Refuse an `export default <expression>` the Prepared module-init could evaluate but leaves out (it has no
 * `*default*` home) and whose evaluation could be observed: leaving it out would drop its effects
 * (`export default (c = 5)`) or its throw (`export default unresolvable`). The refusal is owned by its module's init.
 * Observably inert: a literal, an array or object literal of inert values, and a name initialized by then (an import, a
 * function, or a declaration of its module before the statement). One the module-init cannot evaluate is #8161's:
 * refusing an `await` would turn test262's top-level-await syntax passes into compile errors.
 */
export function refuseDroppedDefaultExport(
  checker: ts.TypeChecker,
  identity: Pick<IrPlanningIdentityContext, "moduleInitUnitIdBySourceFile">,
  moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>,
  diagnostic: IrPlanningDiagnosticOwner,
): void {
  for (const [sourceFile, statements] of moduleInitStatements)
    for (const statement of sourceFile.statements)
      if (
        isModuleInitDefaultExport(statement) &&
        !statements.includes(statement) &&
        !inertDefaultExpression(checker, statement.expression, statement)
      ) {
        diagnostic.active = identity.moduleInitUnitIdBySourceFile.get(sourceFile);
        throw new IrUnsupportedError(
          "type-resolution-unsupported",
          "build",
          "`export default <expression>` is evaluated only for an importer's read of a module that imports nothing",
        );
      }
}

function inertDefaultExpression(checker: ts.TypeChecker, expression: ts.Expression, statement: ts.Statement): boolean {
  const inert = (node: ts.Expression): boolean => inertDefaultExpression(checker, node, statement);
  if (ts.isParenthesizedExpression(expression)) return inert(expression.expression);
  if (ts.isPrefixUnaryExpression(expression)) return ts.isLiteralExpression(expression.operand);
  if (ts.isArrayLiteralExpression(expression))
    return expression.elements.every((element) => ts.isOmittedExpression(element) || inert(element));
  if (ts.isObjectLiteralExpression(expression))
    return expression.properties.every(
      (property) =>
        (ts.isShorthandPropertyAssignment(property) && inert(property.name)) ||
        (ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name) && inert(property.initializer)),
    );
  if (
    ts.isLiteralExpression(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  if (!ts.isIdentifier(expression)) return false;
  const symbol = identifierValueSymbol(checker, expression);
  if (!symbol || (symbol.flags & ts.SymbolFlags.Alias) !== 0) return symbol !== undefined; // an import is initialized
  const declaration = symbol.valueDeclaration;
  return (
    declaration !== undefined &&
    declaration.getSourceFile() === statement.getSourceFile() &&
    (ts.isFunctionDeclaration(declaration) || declaration.getEnd() <= statement.getStart())
  );
}

/**
 * (#5332) The first `export default …` / `export = …` statement, which is
 * module-init WORK the direct front end performs but the population above
 * deliberately excludes.
 *
 * `collectModuleInitPopulation` answers "which statements can the IR module-init
 * body lower?", and an `ExportAssignment` is not a statement that can appear in
 * a function body at all — so excluding it there is right and stays right.
 * But the direct front end DOES queue one into `ctx.moduleInitStatements`
 * (`declarations.ts`, the `__default_expr_N` snapshot-cell arm), and
 * `buildIrModuleInitPlan` correspondingly records an `export-assignment`
 * evaluation so that `reconcileIrModuleInitPlan` lines up with that queue.
 *
 * Identity had no third answer for "the source performs module-init work that
 * this population cannot express", so a source whose ONLY top-level statement
 * was `export default g;` minted no module-init terminal while its plan read
 * `executable` — the disagreement #3525's census turned into a hard
 * `terminal-join` error. This predicate is that third answer: it decides
 * whether the source OWNS a module-init terminal, independently of what that
 * terminal's lowerable population contains.
 *
 * `identity.ts` uses it as the terminal's fallback ANCHOR, so the export
 * assignment gets a terminal without joining the scanned population — it keeps
 * its own `export-assignment` support unit, an empty population keeps
 * `assessModuleInit` at `stmtCount: 0`, and every module-init consumer requires
 * `stmtCount > 0`. So the terminal is minted and the direct path stays the
 * emitter; nothing that compiled before changes route.
 */
export function moduleInitExportAssignment(sourceFile: ts.SourceFile): ts.ExportAssignment | undefined {
  return sourceFile.statements.find(ts.isExportAssignment);
}

/**
 * Whether the source owns a `module-init` terminal unit: it has lowerable
 * top-level statements, or export-assignment work the population cannot carry.
 * Static class initialization is a third owner and is decided by its caller,
 * which already walks the class members it needs for the refusal detail.
 *
 * The selector must PREDICT exactly what `identity.ts` mints:
 * `assessIdentityModuleInit` raises `invalid-module-init` for an inventory
 * module-init terminal it did not expect, so the two sides share this one
 * predicate rather than each spelling the rule out.
 */
export function sourceOwnsModuleInitUnit(sourceFile: ts.SourceFile): boolean {
  return collectModuleInitPopulation(sourceFile).length !== 0 || moduleInitExportAssignment(sourceFile) !== undefined;
}

/** Build the shared void function shape assessed by selection and lowered by integration. */
export function makeModuleInitSynthetic(population: readonly ts.Statement[]): ts.FunctionDeclaration {
  return ts.factory.createFunctionDeclaration(
    /* modifiers */ undefined,
    /* asteriskToken */ undefined,
    MODULE_INIT_UNIT_NAME,
    /* typeParameters */ undefined,
    /* parameters */ [],
    /* type */ undefined,
    ts.factory.createBlock([...population], /* multiLine */ true),
  );
}
