// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8828) On an import cycle a module runs while modules it imports have not run yet, and it can already call their
 * functions (§16.2.1.6.4 InitializeEnvironment creates those at link time). A `let`, `const` or class home answers a
 * read from there by its TDZ slot. The home of a `var` or of a function's value has none: its module's prologue stores
 * the hoisted `undefined` or the function object, so before that a read would answer the empty storage. Such a read is
 * refused by name until those homes are filled at link time (#8616).
 *
 * Early code is what the references of the modules that ran before lead to: their top-level code, and every function
 * declaration that code names, directly or through another one. A function expression counts where it is written. A
 * planned direct call runs a function's body and leaves its home alone.
 */
import { ts } from "../../ts-api.js";
import { identifierValueSymbol } from "../../shared/binding-writes.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { materializesStableArguments } from "../analysis/ast-scope.js";
import { isSyncGeneratorDeclaration } from "../async/generator-selection.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrPlanningDiagnosticOwner, IrPlanningIdentityContext } from "../planning-identity.js";
import { isResolvedBinding } from "./module-export-resolution.js";
import { type ImportRefusalInput, refuse } from "./prepared-import-refusals.js";

interface EarlyReadInput extends ImportRefusalInput {
  readonly identity: ImportRefusalInput["identity"] & Pick<IrPlanningIdentityContext, "sourceFileBySourceId">;
  readonly globalByDeclaration: ReadonlyMap<ts.Declaration, { readonly binding: ModuleBindingGlobal }>;
}

/** Refuse each reference that may reach a home without a TDZ slot before the home's module has filled it. */
export function refuseEarlyModuleReads(input: EarlyReadInput, diagnostic: IrPlanningDiagnosticOwner): void {
  const { moduleExports, identity } = input;
  const homes = unguardedHomes(input);
  if (homes.size === 0) return;
  const early = new Map<ts.Declaration, ts.Node>();
  const entered = new Set<ts.FunctionDeclaration>();
  const refuseEarly = (home: ts.Declaration): void => {
    const reference = early.get(home);
    if (reference)
      refuse(
        { ...input, diagnostic },
        reference,
        `${reference.getText()} is read in code that may run before its module has run (an import cycle, #8616)`,
      );
  };
  // The inventory holds the sources in evaluation order.
  for (const { id } of identity.inventory.sources) {
    const source = identity.sourceFileBySourceId.get(id)!;
    const own = homes.get(source) ?? [];
    own.forEach(refuseEarly);
    // This module's prologue answers its own early reads; without one, they would read the empty storage too.
    const hasPrologue = moduleExports.initializesBeforeItsReaders(source);
    for (const code of topLevelCode(source)) {
      collectReads(input, code, early, entered);
      if (!hasPrologue) own.filter((home) => ts.findAncestor(home, (node) => node === code)).forEach(refuseEarly);
    }
  }
}

/** The homes without a TDZ slot of the modules that lie on an import cycle or are reached from one. */
function unguardedHomes({ globalByDeclaration, moduleExports }: EarlyReadInput): Map<ts.SourceFile, ts.Declaration[]> {
  const homes = new Map<ts.SourceFile, ts.Declaration[]>();
  for (const [declaration, { binding }] of globalByDeclaration) {
    const source = declaration.getSourceFile();
    if (binding.tdzGlobalRef || !moduleExports.mayRunBeforeItsImports(source)) continue;
    if (!homes.has(source)) homes.set(source, []);
    homes.get(source)!.push(declaration);
  }
  return homes;
}

/** A module's top-level code in order, a variable statement by its declarations. */
function topLevelCode(source: ts.SourceFile): readonly ts.Node[] {
  return source.statements.flatMap((statement): readonly ts.Node[] => {
    if (ts.isVariableStatement(statement)) return statement.declarationList.declarations;
    if (ts.isFunctionDeclaration(statement) || ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
      return [];
    return [statement];
  });
}

/** Add to `found` each home `code` may read, and what the function declarations it names or calls may read. */
function collectReads(
  { input: { checker }, moduleExports, directCalls }: EarlyReadInput,
  code: ts.Node,
  found: Map<ts.Declaration, ts.Node>,
  entered: Set<ts.FunctionDeclaration>,
): void {
  const pending: ts.Node[] = [code];
  const add = (reference: ts.Expression, declarations: readonly ts.Declaration[] | undefined): void => {
    const bodyOnly = isDirectCallee(reference, directCalls);
    for (const declaration of declarations ?? []) {
      const fn = ts.isFunctionDeclaration(declaration) ? declaration : undefined;
      if (!found.has(declaration) && !(fn && bodyOnly && !readsOwnFunctionObject(fn)))
        found.set(declaration, reference);
      if (!fn || entered.has(fn)) continue;
      entered.add(fn);
      pending.push(fn);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isValueReference(node)) {
      const symbol = identifierValueSymbol(checker, node);
      const alias = symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0;
      add(node, (alias ? checker.getAliasedSymbol(symbol) : symbol)?.declarations);
    } else if (ts.isPropertyAccessExpression(node)) {
      const member = moduleExports.namespaceMember(node);
      if (member && isResolvedBinding(member)) add(node, [member]);
    }
    ts.forEachChild(node, visit);
  };
  for (let next = pending.pop(); next; next = pending.pop()) visit(next);
}

/**
 * `reference` is the callee of a planned direct call, which reaches the function's unit without its value. A call with
 * a spread argument has a plan too, but from-ast gives it to the dispatcher with the value where there is a home.
 */
function isDirectCallee(reference: ts.Expression, directCalls: EarlyReadInput["directCalls"]): boolean {
  const { parent } = reference;
  return (
    ts.isCallExpression(parent) &&
    parent.expression === reference &&
    directCalls.has(parent) &&
    !parent.arguments.some(ts.isSpreadElement)
  );
}

/** The entry of `fn` reads its own home: (#8038) a generator's prototype, (#8151) an arguments object's `callee`. */
function readsOwnFunctionObject(fn: ts.FunctionDeclaration): boolean {
  return isSyncGeneratorDeclaration(fn) || materializesStableArguments(fn, true);
}
