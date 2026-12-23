// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 S5 — the bindings the module initializer's `var` lists declare
// (`isModuleInitVarList`, `src/shared/var-declaration-lists.ts`). Each binding
// is backed by an exact persistent `__mod_<name>` global, so it needs no
// hoisting support:
//
//   - a top-level `var` statement: its identifier declarations and, where
//     `isModuleInitGlobalDeclaration` says so, its pattern leaves;
//   - a `var` statement or `for (;;)` `var` head in top-level control flow,
//     under the same rule: its identifier declarations (levers L, L2) and its
//     leaves.
//
// Every other `var` is hoisting the IR refuses. The ordinary module
// selector still rejects duplicate declarations, missing initializers,
// use-before-declaration, and any binding the module-global resolver cannot
// represent.

import {
  isModuleInitVarList,
  isTopLevelStatementDeclaration,
  moduleInitVarLists,
  type ScriptVarModel,
} from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { bindingDeclarationList, patternLeaves, type BindingLeaf } from "../bindings/binding-pattern-plan.js";
import { immutableBindingOf } from "../bindings/const-binding-writes.js";
import type { IrModuleBindingDeclaration } from "./module-bindings.js";

/**
 * (#8660) A Script `var` named as a constant of the global object (`NaN`, `Infinity`, `undefined`) declares nothing:
 * the object has the property already (§9.1.1.4.17), and an initializer is a write that fails. A pattern's leaf of
 * that name has no such lowering yet: it stays a binding, whose storage the producer refuses.
 */
export function isGlobalConstantVar(declaration: ts.VariableDeclaration | ts.BindingElement): boolean {
  return (
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    immutableBindingOf(declaration.name) === "global constant"
  );
}

// GlobalDeclarationInstantiation initializes the function once. A bare
// script var with the same name neither allocates a slot nor writes undefined.
// Leave mixed declarations, patterns and loop assignments to the ordinary
// ownership checks. Keep ordinal numbering independent of this decision.
const bareFunctionVars = new WeakMap<ts.SourceFile, ReadonlySet<ts.VariableDeclaration>>();
export function isBareFunctionVar(node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(node) || node.initializer || !ts.isIdentifier(node.name)) return false;
  const source = node.getSourceFile();
  if (ts.isExternalModule(source) || source.isDeclarationFile) return false;
  let known = bareFunctionVars.get(source);
  if (!known) {
    const names = new Set(
      source.statements.flatMap((s) => (ts.isFunctionDeclaration(s) && s.name && s.body ? [s.name.text] : [])),
    );
    const candidates = new Map<ts.VariableDeclaration, string>();
    for (const statement of source.statements) {
      for (const bound of moduleInitBindings(statement, "with-for-in-of-heads")) {
        if (!("name" in bound) || !names.has(bound.name.text)) continue;
        const d = bound.declaration;
        if (
          ts.isVariableDeclaration(d) &&
          !d.type &&
          !d.initializer &&
          !moduleBindingLexicalFlags(d) &&
          isTopLevelStatementDeclaration(d)
        )
          candidates.set(d, bound.name.text);
        else names.delete(bound.name.text);
      }
    }
    known = new Set([...candidates].filter(([, name]) => names.has(name)).map(([d]) => d));
    bareFunctionVars.set(source, known);
  }
  return known.has(node);
}

/** An ES module that imports and re-exports nothing: its initializer runs before every module that imports it. */
export function isLeafModule(
  source: ts.SourceFile,
  resolvedDependencies: ReadonlyMap<ts.SourceFile, readonly ts.SourceFile[]> | undefined,
): boolean {
  return (
    ts.isExternalModule(source) &&
    !resolvedDependencies?.get(source)?.length &&
    !source.statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) ||
        ts.isImportEqualsDeclaration(statement) ||
        (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined),
    )
  );
}

/** The modelled `var` lists ({@link moduleInitVarLists}) of every module-init statement. */
export function collectIrSafeModuleVarDeclarationLists(
  statements: readonly ts.Statement[],
  model: ScriptVarModel,
): ReadonlySet<ts.VariableDeclarationList> {
  return new Set(statements.flatMap((statement) => moduleInitVarLists(statement, model)));
}

/** A name a module-init statement binds to a module global, or a pattern with no one-to-one global. */
export type ModuleInitBinding =
  | { readonly name: ts.Identifier; readonly declaration: ts.VariableDeclaration | BindingLeaf }
  | { readonly unmapped: ts.VariableDeclaration };

/**
 * What one module-init statement binds, in source order: each identifier
 * declaration of a top-level statement or of a modelled `for` head, and each
 * leaf of a modelled `var` list. A lexical top-level pattern has no one-to-one
 * global.
 */
export function moduleInitBindings(statement: ts.Statement, model: ScriptVarModel): ModuleInitBinding[] {
  const lists = ts.isVariableStatement(statement) ? [statement.declarationList] : moduleInitVarLists(statement, model);
  return lists.flatMap((list) => {
    const leavesBind = listBindsModuleInitGlobals(list, model);
    return list.declarations.flatMap((declaration): ModuleInitBinding[] => {
      if (ts.isIdentifier(declaration.name)) return [{ name: declaration.name, declaration }];
      if (!leavesBind) return [{ unmapped: declaration }];
      return [...patternLeaves(declaration.name)].map((leaf) => ({ name: leaf.name, declaration: leaf }));
    });
  });
}

/**
 * Whether the pattern leaves of `list` bind module-init globals: a modelled `var` list's, and (#7953) under the
 * Prepared producer's model a top-level `let`/`const` statement's (its IR owns the storage; the ordinary pipeline
 * shares legacy's slots, which has none for them).
 */
export function listBindsModuleInitGlobals(
  list: ts.VariableDeclarationList | undefined,
  model: ScriptVarModel,
): boolean {
  if (isModuleInitVarList(list, model)) return true;
  return (
    model === "with-for-in-of-heads" && list !== undefined && isTopLevelStatementDeclaration(list.declarations[0]!)
  );
}

/** The `let`/`const` flag of a module binding declaration; a leaf's is its declaration list's. */
export function moduleBindingLexicalFlags(declaration: ts.VariableDeclaration | ts.BindingElement): ts.NodeFlags {
  return (bindingDeclarationList(declaration)?.flags ?? ts.NodeFlags.None) & (ts.NodeFlags.Let | ts.NodeFlags.Const);
}

type VarBinding = ts.VariableDeclaration | BindingLeaf;

const varBindingsBySource = new WeakMap<ts.SourceFile, Map<ScriptVarModel, readonly VarBinding[]>>();

/**
 * The bindings of `sourceFile`'s module-init statements under `model` ({@link moduleInitBindings}) that are not a
 * top-level statement's own declaration, in source order: the leaves of a modelled `var` list and the names of a
 * modelled `for` head.
 */
function moduleInitVarBindings(sourceFile: ts.SourceFile, model: ScriptVarModel): readonly VarBinding[] {
  let byModel = varBindingsBySource.get(sourceFile);
  if (!byModel) varBindingsBySource.set(sourceFile, (byModel = new Map()));
  let declarations = byModel.get(model);
  if (!declarations) {
    declarations = sourceFile.statements
      .flatMap((statement) => moduleInitBindings(statement, model))
      .flatMap((binding) =>
        "name" in binding && !isTopLevelStatementDeclaration(binding.declaration) ? [binding.declaration] : [],
      );
    byModel.set(model, declarations);
  }
  return declarations;
}

/**
 * The module binding declarations of `sourceFile` under `model` in ordinal order: every top-level statement
 * declaration (a pattern keeps its ordinal without a binding, as `module-init-plan.ts` numbers them), then every
 * other module-init binding ({@link moduleInitVarBindings}). Appending them moves no statement declaration's
 * binding id.
 */
export function moduleBindingDeclarationOrder(
  sourceFile: ts.SourceFile,
  model: ScriptVarModel,
): readonly IrModuleBindingDeclaration[] {
  const declarations = sourceFile.statements.flatMap((statement): readonly ts.VariableDeclaration[] =>
    ts.isVariableStatement(statement) ? statement.declarationList.declarations : [],
  );
  return [...declarations, ...moduleInitVarBindings(sourceFile, model)];
}

const leafNamesBySource = new WeakMap<ts.SourceFile, Map<ScriptVarModel, ReadonlySet<string>>>();

/** The names of `sourceFile`'s module-init pattern leaves under `model`; (#8115) a for-of head's are the Prepared model's. */
function moduleInitLeafNames(sourceFile: ts.SourceFile, model: ScriptVarModel): ReadonlySet<string> {
  let byModel = leafNamesBySource.get(sourceFile);
  if (!byModel) leafNamesBySource.set(sourceFile, (byModel = new Map()));
  let names = byModel.get(model);
  if (!names) {
    const leaves = moduleInitVarBindings(sourceFile, model).filter((binding) => ts.isBindingElement(binding));
    byModel.set(model, (names = new Set(leaves.map((leaf) => leaf.name.text))));
  }
  return names;
}

/**
 * (#7106 S5) A leaf whose slot is the carrier: legacy widens a no-default
 * number leaf to `externref` so that `undefined` survives (#3423), while the
 * checker still types it as a number. Its read is a dynamic value, so the
 * checker type of an expression that reads one is no evidence of its IR type.
 */
function isCarrierLeaf(binding: ModuleBindingRepresentation | undefined): boolean {
  return binding !== undefined && ts.isBindingElement(binding.declaration) && binding.valueKind.kind === "dynamic";
}

/** What {@link isCarrierLeaf} reads of a module binding identity. */
interface ModuleBindingRepresentation {
  readonly declaration: ts.Node;
  readonly valueKind: { readonly kind: string };
}

/** The reads under `node` of a module-init leaf under `model` that `resolve` binds to the carrier. */
export function carrierLeafReads(
  node: ts.Node,
  resolve: (identifier: ts.Identifier) => ModuleBindingRepresentation | undefined,
  model: ScriptVarModel,
): ts.Identifier[] {
  const leafNames = moduleInitLeafNames(node.getSourceFile(), model);
  const reads: ts.Identifier[] = [];
  const visit = (child: ts.Node): void => {
    if (!ts.isIdentifier(child)) child.forEachChild(visit);
    else if (leafNames.has(child.text) && isCarrierLeaf(resolve(child))) reads.push(child);
  };
  if (leafNames.size > 0) visit(node);
  return reads;
}

/**
 * Whether `declaration` binds a module-init global: a top-level `VariableStatement`'s own name, in a script or an
 * ES module, or (#7106 S5, L, L2) a leaf, a `for` head's or a nested `var`'s name of a list `model` models. In an ES
 * module only the Prepared producer's model has those (#7685: its IR owns the binding's storage); the ordinary
 * pipeline shares legacy's module slots, where a nested `var` is not one of them. The resolver, the startup plan and
 * the Prepared producer all ask this one rule. (#8660) Under the Prepared model a global constant's `var` binds none.
 */
export function isModuleInitGlobalDeclaration(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  model: ScriptVarModel,
): boolean {
  if (model === "with-for-in-of-heads" && isGlobalConstantVar(declaration)) return false;
  if (isTopLevelStatementDeclaration(declaration)) return true;
  return (
    (model === "with-for-in-of-heads" || !ts.isExternalModule(declaration.getSourceFile())) &&
    listBindsModuleInitGlobals(bindingDeclarationList(declaration), model)
  );
}
