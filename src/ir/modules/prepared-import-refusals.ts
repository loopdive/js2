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
 * - A read of a default import or of `ns.name` for `ns` a namespace import (§10.4.6.8 [[Get]]) whose binding has no
 *   home.
 * - Such a read, from a module whose code can run before a module it imports has run
 *   (`ModuleExports.mayRunBeforeItsImports`: one on an import cycle or imported from one), of a binding with a home that
 *   is no function's. The home's owner then imports nothing, or it would be on the cycle or reached from it too. A
 *   named import of such a binding is refused only where the read may come first (#8828, `early-module-reads.ts`), and
 *   (#8825) no read of a class is: its home has a TDZ slot there.
 * - A read of a default import of `export default <identifier>` whose binding is written: the `*default*` binding
 *   holds the value the statement read (§16.2.3.7), but the read resolves to the identifier's own home, which
 *   follows its later writes (#8163). (#8825) Or whose identifier is a class, where the reader may run between the
 *   class's statement and its default export.
 * - A module that awaits and that another module imports; an `await` in a Script, where it is no keyword.
 * - A namespace member call (`ns.f()`) with no direct-call plan.
 * - (#8162) A namespace import read as a value (`Object.keys(ns)`, `ns["f"]`) whose object has no home, or that has an
 *   export with none, or whose exports the reader may read before the exporting module has run, as above.
 * - (#8844) An `import()` of a module this path cannot evaluate at that time (`unloadableModule`), and code that asks
 *   `import.meta` for a member Node defines, or for one only the run time knows.
 */
import { ts } from "../../ts-api.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { bindingWrites } from "../../shared/binding-write-index.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isResolvedBinding, type ExportResolution, type ModuleExports } from "./module-export-resolution.js";
import type { DynamicImports } from "./dynamic-imports.js";
import { hostImportMetaMember } from "./import-meta.js";
import { importMetaDeclaration, isImportMeta } from "./module-state-homes.js";
import { IrUnsupportedError } from "../outcomes.js";
import { nodeLocation, type IrPlanningDiagnosticOwner, type IrPlanningIdentityContext } from "../planning-identity.js";

/** The slice of the Prepared lowering plan (`SourceUnitLowering`) the refusals read. */
export interface ImportRefusalInput {
  readonly input: {
    readonly checker: ts.TypeChecker;
    readonly sourceFiles: readonly ts.SourceFile[];
    readonly entrySource: ts.SourceFile;
    readonly entrySourceGoal?: "script" | "module";
  };
  readonly identity: Pick<
    IrPlanningIdentityContext,
    "inventory" | "sourceIdBySourceFile" | "moduleInitUnitIdBySourceFile" | "unitIdByDeclaration" | "terminalByUnitId"
  >;
  readonly moduleExports: ModuleExports;
  readonly dynamicImports: DynamicImports;
  /** Each source's Prepared module-init statements. */
  readonly moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>;
  /** The home each binding's declaration has, which a read lowers to. */
  readonly globalByDeclaration: ReadonlyMap<ts.Node, unknown>;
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
export function refuse({ identity, diagnostic }: RefusalContext, node: ts.Node, detail: string): never {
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
 * function declaration).
 */
function refuseDroppedDefaultExport(input: RefusalContext): void {
  for (const [sourceFile, statements] of input.moduleInitStatements) {
    const evaluated = new Set(statements);
    for (const statement of sourceFile.statements)
      if (
        ts.isExportAssignment(statement) &&
        !statement.isExportEquals &&
        !evaluated.has(statement) &&
        !inertExpression(input, statement.expression, statement)
      )
        refuse(input, statement, "`export default <expression>` is evaluated only for an importer's read of its home");
  }
}

/**
 * Refuse a module other than the entry that awaits: its importers run without waiting for it (§16.2.1.6.1.3.5); and an
 * entry that awaits with the Script goal: a SyntaxError.
 */
function refuseAwaitedModule(input: RefusalContext): void {
  for (const [sourceFile, statements] of input.moduleInitStatements) {
    const entry = sourceFile === input.input.entrySource;
    if (entry && input.input.entrySourceGoal !== "script") continue;
    const awaiting = statements.find(suspendsAtAwait);
    if (awaiting) refuse(input, awaiting, entry ? "a Script awaits" : "a module that another module imports awaits");
  }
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
function readBetween(moduleExports: ModuleExports, declared: ts.ClassDeclaration, exported: ts.ExportAssignment) {
  const source = exported.getSourceFile();
  if (!moduleExports.importsItself(source) && !moduleExports.mayRunBeforeItsImports(source)) return false;
  return source.statements.some(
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

/**
 * (#8844) Why the `import()` `call` of `module` is not lowered, if it is not. A guarded evaluation waits for no `await`,
 * and gives the modules of a cycle, which fail together (§16.2.1.6.1.3 step 9.a), one state each. A Script's own text
 * would be a second, Module, source; a computed specifier that names it rejects when it runs.
 */
function unloadableModule(input: RefusalContext, call: ts.CallExpression, module: ts.SourceFile): string | undefined {
  if (!ts.isExternalModule(module))
    return ts.isStringLiteralLike(call.arguments[0]!) ? "import() of a source that is compiled as a Script" : undefined;
  const { moduleExports, dynamicImports } = input;
  if ([...dynamicImports.evaluated].some(moduleExports.mayRunBeforeItsImports))
    return "import() of a module on an import cycle, or that imports one";
  return module.statements.some(suspendsAtAwait) ? "import() of a module that awaits" : undefined;
}

/** (#8844) Refuse to ask `import.meta` for a member that Node's host defines and this one does not. */
function refuseHostImportMeta(input: RefusalContext, meta: ts.MetaProperty): void {
  const member = hostImportMetaMember(meta);
  if (member !== undefined) refuse(input, meta, `import.meta${member}: a compiled module has no file`);
  const home = importMetaDeclaration(meta.getSourceFile());
  if (!home || !input.globalByDeclaration.has(home))
    refuse(input, meta, "import.meta in a module on an import cycle, or that one imports");
}

/** Refuse what the module comment lists, owned by the unit that holds the refused code (`refuse`). */
export function refuseUnloweredImports(plan: ImportRefusalInput, diagnostic: IrPlanningDiagnosticOwner): void {
  const input: RefusalContext = { ...plan, diagnostic };
  refuseDroppedDefaultExport(input);
  refuseAwaitedModule(input);
  const { moduleExports, globalByDeclaration, directCalls } = input;
  const { checker, sourceFiles } = input.input;
  const readsHome = (node: ts.Expression, declaration: ts.Declaration): void => {
    const name = node.getText();
    if (!globalByDeclaration.has(declaration)) refuse(input, node, `${name} reads an export with no Prepared home`);
    if (
      !ts.isFunctionDeclaration(declaration) &&
      !ts.isClassDeclaration(declaration) &&
      moduleExports.initializesBeforeItsReaders(declaration.getSourceFile()) &&
      moduleExports.mayRunBeforeItsImports(node.getSourceFile())
    )
      refuse(input, node, `${name} is read in code that may run before its export is initialized (an import cycle)`);
  };
  /** `node` answers `module`'s namespace object, which reads every export's home. */
  const readsNamespace = (node: ts.Expression, module: ts.SourceFile): void => {
    readsHome(node, module);
    const names = moduleExports.exportedNames(module);
    // [[OwnPropertyKeys]] lists the exports in code unit order; the ordinary object lists its indices first.
    if (names.length > 1 && names.some((name) => /^\d+$/.test(name)))
      refuse(input, node, `${node.getText()} is the namespace of a module that exports an index`);
    for (const name of names) {
      const exported = moduleExports.resolve(module, name);
      if (!isResolvedBinding(exported)) refuse(input, node, `export ${name} resolves to no binding (${exported})`);
      readsHome(node, exported);
    }
  };
  for (const [call, targets] of input.dynamicImports.targets)
    for (const { module, error } of targets) {
      if (error !== undefined) continue;
      const unloadable = unloadableModule(input, call, module);
      if (unloadable !== undefined) refuse(input, call, unloadable);
      if (ts.isExternalModule(module)) readsNamespace(call, module);
    }
  const evaluated = new Set([...input.moduleInitStatements.values()].flat());
  /** `ns` other than as `ns.name`'s object, or as the expression of an `export default` the module-init leaves out. */
  const namespaceValue = (node: ts.Identifier, namespace: ts.NamespaceImport): void => {
    const { parent } = node;
    const unevaluated = ts.isExportAssignment(parent) && !evaluated.has(parent);
    const module = moduleExports.moduleOf(namespace.parent.parent.moduleSpecifier);
    if (!module || unevaluated || !moduleExports.readsNamespaceObject(node)) return;
    readsNamespace(node, module);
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
    if (!resolution || !isResolvedBinding(resolution)) return;
    if (ts.isClassDeclaration(resolution)) return void readsHome(node, resolution);
    if (!ts.isExportAssignment(resolution)) return;
    if (!ts.isIdentifier(resolution.expression)) return void readsHome(node, resolution);
    const exported = checker.getSymbolAtLocation(resolution.expression);
    const declared = exported?.valueDeclaration;
    if (declared && ts.isClassDeclaration(declared) && readBetween(moduleExports, declared, resolution))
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
    if (!isResolvedBinding(resolution) || moduleExports.readsNamespaceObject(node.expression as ts.Identifier)) return;
    const call = node.parent;
    if (ts.isCallExpression(call) && call.expression === node) {
      if (!directCalls.has(call)) refuse(input, node, `${node.getText()}() has no direct-call plan`);
    } else readsHome(node, resolution);
  };
  const visit = (node: ts.Node): void => {
    refuseUnlinkedName(input, node);
    if (ts.isIdentifier(node)) visitIdentifier(node);
    else if (isImportMeta(node)) refuseHostImportMeta(input, node);
    else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member) visitNamespaceMember(node, member);
    }
    ts.forEachChild(node, visit);
  };
  for (const sourceFile of sourceFiles) if (ts.isExternalModule(sourceFile)) visit(sourceFile);
}
