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
 * - A namespace member call (`ns.f()`) that needs no receiver (`ModuleExports.readsNamespaceObject`) and has no
 *   direct-call plan.
 * - (#8162) A namespace import read as a value (`Object.keys(ns)`, `ns["f"]`) whose object has no home, or that has an
 *   export with none, or whose exports the reader may read before the exporting module has run, as above. (#8894) So
 *   does an `import()` that may answer such an object.
 * - (#8990) An `import.meta` asked for a member that Node defines and a compiled module does not have, in a module
 *   whose code may run before its prologue, which makes the object, or as a `new` expression's callee without parentheses.
 * - (#9014) A statement whose attributes no module has, or whose file one source requests under two types.
 */
import { ts } from "../../ts-api.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { bindingWrites } from "../../shared/binding-write-index.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { importPhase } from "../../shared/import-calls.js";
import { isImportMeta } from "../../shared/new-target-reads.js";
import { requestedType } from "../../shared/requested-module.js";
import {
  checkedModule,
  isResolvedBinding,
  type ExportResolution,
  type ModuleExports,
} from "./module-export-resolution.js";
import { IrUnsupportedError } from "../outcomes.js";
import { type DynamicImports, isImportCall } from "./dynamic-imports.js";
import { hostImportMetaMember } from "./import-meta.js";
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
  /** Each source's Prepared module-init statements. */
  readonly moduleInitStatements: ReadonlyMap<ts.SourceFile, readonly ts.Statement[]>;
  /** The home each binding's declaration has, which a read lowers to. */
  readonly globalByDeclaration: ReadonlyMap<ts.Node, unknown>;
  /** (#8894) What the program's `import()` calls load. */
  readonly imports: DynamicImports;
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

/** Why `node`, an import or a re-export of a name, names no binding or more than one; undefined: it links. */
export function unlinkedName(moduleExports: ModuleExports, node: ts.Node): string | undefined {
  const imported = ts.isImportSpecifier(node) || (ts.isImportClause(node) && node.name !== undefined);
  if ((!imported && !ts.isExportSpecifier(node)) || ts.isTypeOnlyImportOrExportDeclaration(node)) return undefined;
  const resolution = ts.isExportSpecifier(node)
    ? moduleExports.resolve(node.getSourceFile(), node.name.text)
    : moduleExports.importBinding(node);
  return resolution === "missing" || resolution === "ambiguous"
    ? `${imported ? "import" : "export"} of ${node.name!.text} resolves to no binding (${resolution})`
    : undefined;
}

function refuseImportMeta(input: RefusalContext, meta: ts.MetaProperty): void {
  const member = hostImportMetaMember(meta);
  if (member !== undefined) refuse(input, meta, `import.meta${member}: a compiled module has no file`);
  if (input.moduleExports.mayRunBeforeItsImports(meta.getSourceFile()))
    refuse(input, meta, "import.meta in a module on an import cycle, or that one imports");
}

/**
 * (#9014) Why the attributes of `node`, an `import` or an `export … from`, cannot be served: none a module has, or a
 * type its file has no module of, or not the one the checker binds its names to (`checkedModule`).
 */
function attributesRefusal({ input, moduleExports }: RefusalContext, node: ts.Node): string | undefined {
  const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier : undefined;
  if (!specifier) return undefined;
  const type = requestedType(specifier);
  if (type === "other") return "an import attribute is not supported";
  const checked = checkedModule(input.checker, specifier);
  return checked && moduleExports.moduleOf(specifier) !== checked && input.sourceFiles.includes(checked)
    ? `${specifier.getText()} is requested as ${type}, and the program holds or requests it under another type`
    : undefined;
}

/** Refuse what the module comment lists, owned by the unit that holds the refused code (`refuse`). */
export function refuseUnloweredImports(plan: ImportRefusalInput, diagnostic: IrPlanningDiagnosticOwner): void {
  const input: RefusalContext = { ...plan, diagnostic };
  refuseDroppedDefaultExport(input);
  refuseAwaitedModule(input);
  const { moduleExports, globalByDeclaration, directCalls, imports } = input;
  const { checker, sourceFiles } = input.input;
  const readsHome = (node: ts.Expression, declaration: ts.Declaration): void => {
    const name = node.getText();
    if (!globalByDeclaration.has(declaration)) {
      const read = ts.isSourceFile(declaration) ? `the namespace of ${declaration.fileName}` : "an export";
      refuse(input, node, `${name} reads ${read} with no Prepared home`);
    }
    if (
      !ts.isFunctionDeclaration(declaration) &&
      !ts.isClassDeclaration(declaration) &&
      moduleExports.initializesBeforeItsReaders(declaration.getSourceFile()) &&
      moduleExports.mayRunBeforeItsImports(node.getSourceFile())
    )
      refuse(input, node, `${name} is read in code that may run before its export is initialized (an import cycle)`);
  };
  const evaluated = new Set([...input.moduleInitStatements.values()].flat());
  /** `ns` other than as `ns.name`'s object, or as the expression of an `export default` the module-init leaves out. */
  const namespaceValue = (node: ts.Identifier, namespace: ts.NamespaceImport): void => {
    const { parent } = node;
    const unevaluated = ts.isExportAssignment(parent) && !evaluated.has(parent);
    const module = moduleExports.moduleOf(namespace.parent.parent.moduleSpecifier);
    if (!module || unevaluated || !moduleExports.readsNamespaceObject(node)) return;
    readsNamespace(node, module);
  };
  const readsNamespace = (node: ts.Expression, module: ts.SourceFile): void => {
    readsHome(node, module);
    const names = moduleExports.exportedNames(module);
    // [[OwnPropertyKeys]] lists the exports in code unit order; the ordinary object lists its indices first, by number.
    const ordinary = Object.keys(Object.fromEntries(names.map((name) => [name, 0])));
    if (names.some((name, index) => name !== ordinary[index]))
      refuse(input, node, `${node.getText()} is the namespace of a module that exports an index after another name`);
    for (const name of names) {
      const exported = moduleExports.resolve(module, name);
      if (!isResolvedBinding(exported)) refuse(input, node, `export ${name} resolves to no binding (${exported})`);
      readsHome(node, exported);
    }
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
    const unlinked = unlinkedName(moduleExports, node);
    if (unlinked) refuse(input, node, unlinked);
    const mistyped = attributesRefusal(input, node);
    if (mistyped) refuse(input, node, mistyped);
    if (ts.isIdentifier(node)) visitIdentifier(node);
    else if (isImportMeta(node)) refuseImportMeta(input, node);
    else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "")
      refuse(input, node, "`new import.meta…`: TypeScript reads no callee there; write `new (import.meta.X)()`");
    else if (isImportCall(node))
      imports.sitesOf
        .get(node.getSourceFile())
        ?.get(importPhase(node))
        ?.targets.flatMap(({ module }) => [module, ...imports.evaluationOrder(module)])
        .forEach((module) => readsNamespace(node, module));
    else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member) visitNamespaceMember(node, member);
    }
    ts.forEachChild(node, visit);
  };
  for (const sourceFile of sourceFiles)
    if (ts.isExternalModule(sourceFile) || imports.sitesOf.has(sourceFile)) visit(sourceFile);
}
