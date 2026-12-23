// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8093) The planning refusals of the Prepared whole-program path's import bindings: each use of a default or
 * namespace import, and each `export default <expression>`, that the lowering does not take, refused by name before
 * any body is lowered, so no unit is claimed and then withdrawn (an abort body).
 *
 * - An `export default <expression>` the module-init leaves out (it has no `*default*` home) and whose evaluation
 *   could be observed: leaving it out would drop its effects (`export default (c = 5)`) or its throw.
 * - An import or a re-export of a name its module does not export, or that two `export *` provide (§16.2.1.7.3.1
 *   InitializeEnvironment: a SyntaxError at link time).
 * - A write of an import binding (an immutable binding, §9.1.1.5.5 CreateImportBinding: a TypeError).
 * - A read of a default import or of `ns.name` for `ns` a namespace import (§10.4.6.8 [[Get]]) whose binding has no
 *   home, or that resolves to no binding, or that writes, updates or deletes the member (§10.4.6.9 [[Set]] and
 *   §10.4.6.10 [[Delete]] answer false: in module code, a TypeError).
 * - Such a read, from a module whose code can run before a module it imports has run
 *   (`ModuleExports.mayRunBeforeItsImports`: one on an import cycle or imported from one), of a binding with a home that
 *   is no function's. The home's owner then imports nothing, or it would be on the cycle or reached from it too. A
 *   named import of such a binding is not refused: this path evaluates the owner first, where the order of
 *   §16.2.1.6.1.3 may put the reader first (#8616).
 * - (#8825) Such a read of a class, by its imported name too.
 * - (#8825) A class of a module on an import cycle, or reached from one, where startup does not run those modules in the
 *   order of their requests: a read §16.2.1.6.1.3 puts before the class's definition would answer the class (#8828).
 * - A read of a default import of `export default <identifier>` whose binding is written: the `*default*` binding
 *   holds the value the statement read (§16.2.3.7), but the read resolves to the identifier's own home, which
 *   follows its later writes (#8163). Or whose identifier is a namespace import, which has no home (#8162). (#8825) Or
 *   whose identifier is a class, where the reader may run between the class's statement and its default export.
 * - A namespace member call (`ns.f()`) with no direct-call plan.
 * - A namespace import read as a value (`Object.keys(ns)`, `ns["f"]`): there is no namespace object yet (#8162).
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol, occurrenceIsWriteTarget } from "../../shared/binding-writes.js";
import { bindingWrites } from "../../shared/binding-write-index.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isResolvedBinding, type ExportResolution, type ModuleExports } from "./module-export-resolution.js";
import { IrUnsupportedError } from "../outcomes.js";
import { nodeLocation, type IrPlanningDiagnosticOwner, type IrPlanningIdentityContext } from "../planning-identity.js";

/** The slice of the Prepared lowering plan (`SourceUnitLowering`) the refusals read. */
interface ImportRefusalInput {
  readonly input: { readonly checker: ts.TypeChecker; readonly sourceFiles: readonly ts.SourceFile[] };
  readonly identity: Pick<
    IrPlanningIdentityContext,
    "inventory" | "sourceIdBySourceFile" | "moduleInitUnitIdBySourceFile" | "unitIdByDeclaration" | "terminalByUnitId"
  >;
  readonly moduleExports: ModuleExports;
  /** Each source's Prepared module-init statements. */
  readonly moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>;
  /** The home each binding's declaration has, which a read lowers to. */
  readonly globalByDeclaration: ReadonlyMap<ts.Declaration, unknown>;
  /** The planned direct calls. */
  readonly directCalls: ReadonlyMap<ts.CallExpression, unknown>;
}

interface RefusalContext extends ImportRefusalInput {
  readonly diagnostic: IrPlanningDiagnosticOwner;
}

/**
 * The refusal is owned by the terminal unit whose code holds `node`, else by its module's init, else (an import
 * declaration of a module with no top-level code) by a unit of its module, else by none.
 */
function refuse({ identity, diagnostic }: RefusalContext, node: ts.Node, detail: string): never {
  const source = node.getSourceFile();
  const sourceId = identity.sourceIdBySourceFile.get(source)!;
  let owner =
    identity.moduleInitUnitIdBySourceFile.get(source) ??
    identity.inventory.terminalUnits.find((unit) => unit.sourceId === sourceId)?.id;
  for (let scope: ts.Node | undefined = node; scope; scope = scope.parent) {
    const unitId = identity.unitIdByDeclaration.get(scope);
    if (unitId && identity.terminalByUnitId.has(unitId)) {
      owner = unitId;
      break;
    }
  }
  diagnostic.active = owner;
  if (!owner) diagnostic.unowned = nodeLocation(sourceId, node);
  throw new IrUnsupportedError("type-resolution-unsupported", "build", detail);
}

/**
 * Refuse an `export default <expression>` that is not one of `moduleInitStatements` and is not observably inert: a
 * literal, a function or arrow expression, an array or object literal of inert values, or a name initialized by then
 * (a `var`, a function, a declaration of its module before the statement, a namespace import, or an import of a
 * function declaration). One that awaits is #8161's: refusing an `await` would turn test262's top-level-await syntax
 * passes into compile errors.
 */
function refuseDroppedDefaultExport(input: RefusalContext): void {
  for (const [sourceFile, statements] of input.moduleInitStatements) {
    const evaluated = new Set(statements);
    for (const statement of sourceFile.statements)
      if (
        ts.isExportAssignment(statement) &&
        !statement.isExportEquals &&
        !evaluated.has(statement) &&
        !awaits(statement.expression) &&
        !inertExpression(input, statement.expression, statement)
      )
        refuse(input, statement, "`export default <expression>` is evaluated only for an importer's read of its home");
  }
}

/** Refuse the first class whose module's place among the modules of an import cycle is not its evaluation's. */
function refuseMisorderedCycleClass(context: RefusalContext): void {
  const { identity, input, moduleExports } = context;
  const { sources } = identity.inventory;
  const entryId = sources.find(({ kind }) => kind === "entry")?.id;
  const entry = input.sourceFiles.find((source) => identity.sourceIdBySourceFile.get(source) === entryId);
  if (!entry) return;
  const requested = moduleExports.earlyModulesInRequestOrder(entry);
  const startup = new Map(sources.map(({ id }, index) => [id, index]));
  const place = (source: ts.SourceFile): number => startup.get(identity.sourceIdBySourceFile.get(source)!)!;
  if (requested.every((source, index) => index === 0 || place(requested[index - 1]!) < place(source))) return;
  for (const source of requested) {
    const node = source.statements.find(ts.isClassDeclaration);
    if (node)
      refuse(
        context,
        node,
        `class ${node.name?.text ?? "default"} is in an import cycle whose modules startup runs in another order (#8828)`,
      );
  }
}

function awaits(node: ts.Node): boolean {
  if (ts.isAwaitExpression(node)) return true;
  return !ts.isFunctionLike(node) && ts.forEachChild(node, (child) => awaits(child) || undefined) === true;
}

function inertExpression(input: RefusalContext, expression: ts.Expression, statement: ts.Statement): boolean {
  const inert = (node: ts.Expression): boolean => inertExpression(input, node, statement);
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
    ts.isFunctionExpression(expression) ||
    ts.isArrowFunction(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword
  )
    return true;
  return ts.isIdentifier(expression) && initializedName(input, expression, statement);
}

/** Whether reading `name` at `statement` cannot throw: its binding is initialized by then. */
function initializedName(input: RefusalContext, name: ts.Identifier, statement: ts.Statement): boolean {
  const symbol = identifierValueSymbol(input.input.checker, name);
  const declaration = symbol?.declarations?.[0];
  if (!declaration) return false;
  if (ts.isNamespaceImport(declaration)) return true;
  if (ts.isImportClause(declaration) || ts.isImportSpecifier(declaration)) {
    const imported = input.moduleExports.importBinding(declaration);
    if (imported === undefined || !isResolvedBinding(imported)) return false;
    // (#8825) A class is initialized once its module has run, which a module off every import cycle can rely on.
    return (
      ts.isFunctionDeclaration(imported) ||
      (ts.isClassDeclaration(imported) && !input.moduleExports.mayRunBeforeItsImports(statement.getSourceFile()))
    );
  }
  return (
    declaration.getSourceFile() === statement.getSourceFile() &&
    (ts.isFunctionDeclaration(declaration) ||
      (ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.BlockScoped) === 0) ||
      declaration.getEnd() <= statement.getStart())
  );
}

/** Whether a statement between `declared` and `exported`, of one module, may run code that reads the default export. */
function runsBetween(declared: ts.ClassDeclaration, exported: ts.ExportAssignment): boolean {
  return exported
    .getSourceFile()
    .statements.some(
      (statement) =>
        statement.pos >= declared.end &&
        statement.end <= exported.pos &&
        !ts.isFunctionDeclaration(statement) &&
        !ts.isImportDeclaration(statement) &&
        !ts.isExportDeclaration(statement),
    );
}

/** Refuse an import or a re-export of a name that `ModuleExports` finds no binding for, or more than one. */
function refuseUnlinkedName(input: RefusalContext, node: ts.Node): void {
  const imported = ts.isImportSpecifier(node) || (ts.isImportClause(node) && node.name !== undefined);
  if ((!imported && !ts.isExportSpecifier(node)) || ts.isTypeOnlyImportOrExportDeclaration(node)) return;
  const resolution = ts.isExportSpecifier(node)
    ? input.moduleExports.resolve(node.getSourceFile(), node.name.text)
    : input.moduleExports.importBinding(node);
  if (resolution === "missing" || resolution === "ambiguous")
    refuse(
      input,
      node,
      `${imported ? "import" : "export"} of ${node.name!.text} resolves to no binding (${resolution})`,
    );
}

/** Refuse what the module comment lists, owned by the unit that holds the refused code (`refuse`). */
export function refuseUnloweredImports(plan: ImportRefusalInput, diagnostic: IrPlanningDiagnosticOwner): void {
  const input: RefusalContext = { ...plan, diagnostic };
  refuseDroppedDefaultExport(input);
  refuseMisorderedCycleClass(input);
  const { moduleExports, globalByDeclaration, directCalls } = input;
  const { checker, sourceFiles } = input.input;
  const readsHome = (node: ts.Expression, declaration: ts.Declaration): void => {
    const name = node.getText();
    if (!globalByDeclaration.has(declaration)) refuse(input, node, `${name} reads an export with no Prepared home`);
    if (
      !ts.isFunctionDeclaration(declaration) &&
      moduleExports.initializesBeforeItsReaders(declaration.getSourceFile()) &&
      moduleExports.mayRunBeforeItsImports(node.getSourceFile())
    )
      refuse(input, node, `${name} is read in code that may run before its export is initialized (an import cycle)`);
  };
  const importedEarly = (node: ts.Node): boolean => moduleExports.mayRunBeforeItsImports(node.getSourceFile());
  const evaluated = new Set([...input.moduleInitStatements.values()].flat());
  /** `ns` other than as `ns.name`'s object, or as the expression of an `export default` the module-init leaves out. */
  const namespaceValue = (node: ts.Identifier, namespace: ts.NamespaceImport): void => {
    const { parent } = node;
    const unevaluated = ts.isExportAssignment(parent) && !evaluated.has(parent);
    const member = ts.isPropertyAccessExpression(parent) && parent.expression === node;
    if (!member && !unevaluated && moduleExports.moduleOf(namespace.parent.parent.moduleSpecifier))
      refuse(
        input,
        node,
        `${node.text} is a namespace import read as a value, and there is no namespace object (#8162)`,
      );
  };
  const visitIdentifier = (node: ts.Identifier): void => {
    if (!isValueReference(node) || ts.isExportSpecifier(node.parent)) return;
    const declarations = identifierValueSymbol(checker, node)?.declarations;
    const namespace = declarations?.find(ts.isNamespaceImport);
    if (namespace) return void namespaceValue(node, namespace);
    const binding = declarations?.find(
      (declaration): declaration is ts.ImportClause | ts.ImportSpecifier =>
        ts.isImportClause(declaration) || ts.isImportSpecifier(declaration),
    );
    const resolution = binding && moduleExports.importBinding(binding);
    if (!resolution) return;
    if (occurrenceIsWriteTarget(node, false))
      refuse(input, node, `${node.text} writes an import binding, which is not writable`);
    if (!isResolvedBinding(resolution)) return;
    if (ts.isClassDeclaration(resolution)) return void readsHome(node, resolution);
    if (!ts.isExportAssignment(resolution)) return;
    if (!ts.isIdentifier(resolution.expression)) return void readsHome(node, resolution);
    const exported = checker.getSymbolAtLocation(resolution.expression);
    if (exported?.declarations?.some(ts.isNamespaceImport))
      refuse(
        input,
        node,
        `${node.text} reads \`export default ${resolution.expression.text}\`, a namespace import, and there is no namespace object (#8162)`,
      );
    const declared = exported?.valueDeclaration;
    if (declared && ts.isClassDeclaration(declared) && runsBetween(declared, resolution) && importedEarly(resolution))
      refuse(
        input,
        node,
        `${node.text} may be read after \`${exported.name}\` is defined and before its default export`,
      );
    const writes = exported ? bindingWrites(checker, sourceFiles, exported) : [];
    if (writes.some(({ target }) => !ts.isVariableDeclaration(target.parent) || target.parent.name !== target))
      refuse(
        input,
        node,
        `${node.text} reads \`export default ${resolution.expression.text}\`, whose binding is written`,
      );
  };
  const visitNamespaceMember = (node: ts.PropertyAccessExpression, resolution: ExportResolution): void => {
    if (occurrenceIsWriteTarget(node, false))
      refuse(input, node, `${node.getText()} writes a namespace object's member, which is not writable`);
    if (!isResolvedBinding(resolution)) refuse(input, node, `${node.getText()} resolves to no binding (${resolution})`);
    const call = node.parent;
    if (ts.isCallExpression(call) && call.expression === node) {
      if (!directCalls.has(call)) refuse(input, node, `${node.getText()}() has no direct-call plan`);
    } else readsHome(node, resolution);
  };
  const visit = (node: ts.Node): void => {
    refuseUnlinkedName(input, node);
    if (ts.isIdentifier(node)) visitIdentifier(node);
    else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member) visitNamespaceMember(node, member);
    }
    ts.forEachChild(node, visit);
  };
  for (const sourceFile of sourceFiles) if (ts.isExternalModule(sourceFile)) visit(sourceFile);
}
