// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Walks the statements of the code that can run.
import type ts from "typescript";
import { ts as api } from "../../../../src/ts-api.ts";
import type { Definitions } from "./definitions.mts";
import type { Evaluation } from "./evaluation.mts";
import { isPrimitive, join, type Known, STRING, UNDEFINED } from "./known.mts";
import type { Names } from "./names.mts";
import type { ProgramFlow } from "./program-flow.mts";
import type { Stores } from "./stores.mts";

/** Every key that `for … in` can give, or undefined where the file does not spell them all. */
function enumerated(value: Known): Set<string> | undefined {
  const keys = new Set<string>();
  const seen = new Set<Known["types"]>();
  const visit = ({ types, open: unknown }: Known): boolean => {
    if (seen.has(types)) return true;
    seen.add(types);
    return (
      !unknown &&
      [...types].every((type) => {
        if (typeof type === "string") return isPrimitive(type) && type !== "string";
        const names = type.names();
        for (const name of names ?? []) keys.add(name);
        return names !== undefined && visit(type.prototypes);
      })
    );
  };
  return visit(value) ? keys : undefined;
}

export class Statements {
  constructor(
    private readonly evaluation: Evaluation,
    private readonly checker: ts.TypeChecker,
  ) {}

  private get flow(): ProgramFlow {
    return this.evaluation.flow;
  }

  private get names(): Names {
    return this.evaluation.names;
  }

  private get stores(): Stores {
    return this.evaluation.stores;
  }

  private get definitions(): Definitions {
    return this.evaluation.definitions;
  }

  readonly statement = (node: ts.Node): void => {
    if (api.isFunctionDeclaration(node)) {
      if (node.body)
        this.names.bind(node.name && this.checker.getSymbolAtLocation(node.name), this.definitions.function(node));
      if (node.body && !node.name) this.flow.outside.handOut(this.definitions.function(node));
    } else if (api.isClassDeclaration(node)) this.definitions.class(node);
    else if (api.isVariableDeclaration(node)) {
      if (node.initializer) this.stores.assign(node.name, this.evaluation.expression(node.initializer));
    } else if (api.isReturnStatement(node))
      this.evaluation.place.fn?.result.add(node.expression ? this.evaluation.expression(node.expression) : UNDEFINED);
    else if (api.isThrowStatement(node)) this.flow.thrown.add(this.evaluation.expression(node.expression));
    else if (api.isForInStatement(node)) this.#forIn(node);
    else if (api.isForOfStatement(node)) {
      const values = this.evaluation.expression(node.expression);
      this.#assignLoop(node.initializer, this.flow.iterate(values, node, node.awaitModifier && "await"));
      this.statement(node.statement);
    } else if (api.isWithStatement(node)) {
      this.stores.scopeObjects.add(this.evaluation.expression(node.expression));
      this.statement(node.statement);
    } else if (api.isTryStatement(node)) this.#try(node);
    else if (api.isLabeledStatement(node)) this.statement(node.statement);
    else if (api.isExportDeclaration(node)) this.#exports(node);
    else if (api.isExportAssignment(node)) this.flow.outside.handOut(this.evaluation.expression(node.expression));
    else if (api.isBreakOrContinueStatement(node) || api.isImportDeclaration(node)) return;
    else if (api.isExpression(node)) this.evaluation.expression(node);
    else api.forEachChild(node, this.statement);
  };

  #exports({ exportClause, moduleSpecifier }: ts.ExportDeclaration): void {
    if (moduleSpecifier || !exportClause || !api.isNamedExports(exportClause)) return;
    for (const { propertyName, name } of exportClause.elements) {
      const local = propertyName ?? name;
      const symbol = this.checker.getExportSpecifierLocalTargetSymbol(local.parent as ts.ExportSpecifier);
      this.flow.outside.handOut(this.names.read(symbol, local as ts.Identifier));
    }
  }

  #try({ tryBlock, catchClause, finallyBlock }: ts.TryStatement): void {
    this.statement(tryBlock);
    if (catchClause?.variableDeclaration) {
      const { thrown, builtIns } = this.flow;
      this.stores.assign(catchClause.variableDeclaration.name, join(thrown, builtIns.error(catchClause)));
    }
    if (catchClause) this.statement(catchClause.block);
    if (finallyBlock) this.statement(finallyBlock);
  }

  #assignLoop(target: ts.ForInitializer, value: Known): void {
    if (api.isVariableDeclarationList(target))
      for (const { name } of target.declarations) this.stores.assign(name, value);
    else this.stores.assign(target, value);
  }

  #forIn(node: ts.ForInStatement): void {
    const from = this.evaluation.expression(node.expression);
    if (from.types.size === 0 && !from.open) return;
    this.#assignLoop(node.initializer, STRING);
    const target = api.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]?.name : undefined;
    const symbol = target && this.checker.getSymbolAtLocation(target);
    const keys = from.open || !symbol || !this.names.isWrittenOnce(symbol) ? undefined : enumerated(from);
    if (!keys) return this.statement(node.statement);
    for (const key of keys) {
      this.evaluation.constants.set(symbol!, key);
      this.statement(node.statement);
    }
    this.evaluation.constants.delete(symbol!);
  }
}
