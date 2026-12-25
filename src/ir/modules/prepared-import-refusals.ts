// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8093) The planning refusals of the Prepared whole-program path's import bindings: each use of a default or
 * namespace import, and each `export default <expression>`, that the lowering does not take, refused by name before
 * any body is lowered, so no unit is claimed and then withdrawn (an abort body).
 *
 * - An `export default <expression>` whose evaluation could be observed (`inert-default-export.ts`), in a program whose
 *   `*default*` bindings can have no home (`declarationsReadAsValues`): one of a Script and modules.
 * - An import or a re-export of a name its module does not export, or that two `export *` provide (§16.2.1.7.3.1
 *   InitializeEnvironment: a SyntaxError at link time).
 * - A read of a default import or of `ns.name` for `ns` a namespace import (§10.4.6.8 [[Get]]) whose binding has no
 *   home.
 * - (#8825) A read of a default import of `export default C` for a class `C`, where the reader may run between the
 *   class's statement and its default export.
 * - An `await` in a Script, where it is no keyword. (#9336) A module that awaits beside a deferred import.
 * - A namespace member call (`ns.f()`) that needs no receiver (`ModuleExports.readsNamespaceObject`) and has no
 *   direct-call plan.
 * - (#8162) A namespace import read as a value (`Object.keys(ns)`, `ns["f"]`) whose object has no home, or that has an
 *   export with none. (#8894) So does an `import()` that may answer such an object.
 * - (#8990) An `import.meta` asked for a member that Node defines and a compiled module does not have, or as a `new`
 *   expression's callee without parentheses.
 * - (#9014) A statement whose attributes no module has, or whose file one source requests under two types.
 */
import { ts } from "../../ts-api.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { isImportMeta } from "../../shared/new-target-reads.js";
import { requestedType } from "../../shared/requested-module.js";
import {
  checkedModule,
  isResolvedBinding,
  type ExportResolution,
  type ModuleExports,
} from "./module-export-resolution.js";
import { IrUnsupportedError } from "../outcomes.js";
import { type DynamicImports, isImportCall, loadedModules } from "./dynamic-imports.js";
import { isInertDefaultExport } from "./inert-default-export.js";
import { hostImportMetaMember } from "./import-meta.js";
import { nodeLocation, type IrPlanningDiagnosticOwner, type IrPlanningIdentityContext } from "../planning-identity.js";

/** The slice of the Prepared lowering plan (`SourceUnitLowering`) the refusals read. */
interface ImportRefusalInput {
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

/** Refuse an `export default <expression>` that is not one of `moduleInitStatements` and could be observed. */
function refuseDroppedDefaultExport(input: RefusalContext): void {
  for (const [sourceFile, statements] of input.moduleInitStatements) {
    const evaluated = new Set(statements);
    for (const statement of sourceFile.statements)
      if (
        ts.isExportAssignment(statement) &&
        !statement.isExportEquals &&
        !evaluated.has(statement) &&
        !isInertDefaultExport(input.input.checker, input.moduleExports, statement)
      )
        refuse(input, statement, "`export default <expression>` has no home in this program");
  }
}

/** Refuse an entry that awaits with the Script goal: a SyntaxError. */
function refuseAwaitingScript(input: RefusalContext): void {
  const { entrySource, entrySourceGoal } = input.input;
  if (entrySourceGoal !== "script") return;
  const awaiting = input.moduleInitStatements.get(entrySource)?.find(suspendsAtAwait);
  if (awaiting) refuse(input, awaiting, "a Script awaits");
}

/** Refuse a module that awaits beside a deferred import (#9336), whose evaluation cannot wait for one. */
function refuseAwaitBesideDefer(input: RefusalContext): void {
  if (!input.imports.asyncGraph || !input.imports.evaluator) return;
  const awaiting = [...input.moduleInitStatements]
    .filter(([source]) => source !== input.input.entrySource)
    .flatMap(([, statements]) => statements.filter(suspendsAtAwait));
  refuse(input, awaiting[0]!, "a module awaits in a program that defers one");
}

/** Whether a statement between `declared` and `exported`, of one module, may run code that reads the default export. */
function readBetween(moduleExports: ModuleExports, declared: ts.ClassDeclaration, exported: ts.ExportAssignment) {
  const source = exported.getSourceFile();
  if (!moduleExports.importsMayReadEarly(source)) return false;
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
  refuseAwaitingScript(input);
  refuseAwaitBesideDefer(input);
  const { moduleExports, globalByDeclaration, directCalls, imports } = input;
  const { checker, sourceFiles } = input.input;
  const readsHome = (node: ts.Expression, declaration: ts.Declaration): void => {
    const name = node.getText();
    if (!globalByDeclaration.has(declaration)) {
      const read = ts.isSourceFile(declaration) ? `the namespace of ${declaration.fileName}` : "an export";
      refuse(input, node, `${name} reads ${read} with no Prepared home`);
    }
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
    else if (isImportCall(node)) loadedModules(node, imports).forEach((module) => readsNamespace(node, module));
    else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member) visitNamespaceMember(node, member);
    }
    ts.forEachChild(node, visit);
  };
  for (const sourceFile of sourceFiles)
    if (ts.isExternalModule(sourceFile) || imports.sitesOf.has(sourceFile)) visit(sourceFile);
}
