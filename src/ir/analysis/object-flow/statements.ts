// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Walks the statements of the code that can run.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { Evaluation } from "./evaluation.js";
import { isPrimitive, join, type Known, STRING, UNDEFINED } from "./known.js";
import { storeWhereMissing } from "./store-where-missing.js";
import { testsOf, testsOfClauses } from "./tag-tests.js";

/** Every key that `for … in` can give, with "0" for any index of a string, or undefined where the file does not spell them all. */
function enumerated(value: Known): Set<string> | undefined {
  const keys = new Set<string>();
  const seen = new Set<Known["types"]>();
  const visit = ({ types, open: unknown }: Known): boolean => {
    if (seen.has(types)) return true;
    seen.add(types);
    return (
      !unknown &&
      [...types].every((type) => {
        if (type === "string") keys.add("0");
        if (typeof type === "string") return isPrimitive(type);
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

  /** Runs a statement of the file, and then the functions that it calls and that have a context for the call. */
  readonly atTop = (node: ts.Statement): void => {
    const { clock, contexts } = this.evaluation.flow;
    clock.during(node, () => this.statement(node));
    for (const context of contexts.startedBy(node))
      contexts.within(context, () => clock.during(node, () => this.evaluation.definitions.body(context.fn)));
  };

  readonly statement = (node: ts.Node): void => {
    if (api.isFunctionDeclaration(node)) {
      if (!node.body) return;
      const made = this.evaluation.definitions.function(node);
      if (node.name) this.evaluation.names.bind(this.checker.getSymbolAtLocation(node.name), made);
      else this.evaluation.flow.outside.handOut(made);
    } else if (api.isClassDeclaration(node)) {
      const made = this.evaluation.definitions.class(node);
      if (!node.name) this.evaluation.flow.outside.handOut(made);
    } else if (api.isVariableDeclaration(node)) {
      if (node.initializer) this.evaluation.stores.assign(node.name, this.evaluation.expression(node.initializer));
    } else if (api.isReturnStatement(node))
      this.evaluation.place.fn?.result.add(node.expression ? this.evaluation.expression(node.expression) : UNDEFINED);
    else if (api.isIfStatement(node)) this.#if(node);
    else if (api.isSwitchStatement(node)) this.#switch(node);
    else if (api.isThrowStatement(node)) this.evaluation.flow.thrown.add(this.evaluation.expression(node.expression));
    else if (api.isForInStatement(node)) this.#forIn(node);
    else if (api.isForOfStatement(node)) {
      const values = this.evaluation.expression(node.expression);
      this.#assignLoop(
        node.initializer,
        this.evaluation.flow.iterate(values, node, { isAwaited: node.awaitModifier !== undefined }),
      );
      this.statement(node.statement);
    } else if (api.isWithStatement(node)) {
      this.evaluation.stores.scopeObjects.add(this.evaluation.expression(node.expression));
      this.statement(node.statement);
    } else if (api.isTryStatement(node)) this.#try(node);
    else if (api.isLabeledStatement(node)) this.statement(node.statement);
    else if (api.isExportDeclaration(node)) this.#exports(node);
    else if (api.isExportAssignment(node)) this.evaluation.exportDefault(node);
    else if (api.isBreakOrContinueStatement(node) || api.isImportDeclaration(node)) return;
    else if (api.isExpression(node)) this.evaluation.expression(node);
    else api.forEachChild(node, this.statement);
  };

  #if(node: ts.IfStatement): void {
    this.evaluation.expression(node.expression);
    const holds = this.evaluation.decided(node.expression);
    const store = storeWhereMissing(node);
    if (holds !== false && (!store || store.canRun(this.evaluation.valueOf(store.tested))))
      this.#where(node.expression, true, node.thenStatement);
    if (holds !== true && node.elseStatement) this.#where(node.expression, false, node.elseStatement);
  }

  /** Walks `node`, which only runs where `condition` is true, or false. */
  #where(condition: ts.Expression, holds: boolean, node: ts.Statement): void {
    this.evaluation.where(testsOf(condition, holds), node, () => this.statement(node));
  }

  #switch(node: ts.SwitchStatement): void {
    this.evaluation.expression(node.expression);
    const tests = testsOfClauses(node);
    node.caseBlock.clauses.forEach((clause, index) => {
      if (api.isCaseClause(clause)) this.evaluation.expression(clause.expression);
      this.evaluation.where(tests[index]!, node, () => clause.statements.forEach(this.statement));
    });
  }

  #exports(node: ts.ExportDeclaration): void {
    const { exportClause, moduleSpecifier } = node;
    if (moduleSpecifier || !exportClause || !api.isNamedExports(exportClause)) return;
    // (#9165) Another module imports the declaration that the name means.
    if (node.getSourceFile() !== this.evaluation.entry) return;
    for (const { propertyName, name } of exportClause.elements) {
      const local = propertyName ?? name;
      const target = this.checker.getExportSpecifierLocalTargetSymbol(local.parent as ts.ExportSpecifier);
      this.evaluation.names.export(this.evaluation.imported(target), local as ts.Identifier);
    }
  }

  #try({ tryBlock, catchClause, finallyBlock }: ts.TryStatement): void {
    this.statement(tryBlock);
    if (catchClause?.variableDeclaration) {
      const { thrown, builtIns } = this.evaluation.flow;
      this.evaluation.stores.assign(catchClause.variableDeclaration.name, join(thrown, builtIns.error(catchClause)));
    }
    if (catchClause) this.statement(catchClause.block);
    if (finallyBlock) this.statement(finallyBlock);
  }

  #assignLoop(target: ts.ForInitializer, value: Known): void {
    if (api.isVariableDeclarationList(target))
      for (const { name } of target.declarations) this.evaluation.stores.assign(name, value);
    else this.evaluation.stores.assign(target, value);
  }

  #forIn(node: ts.ForInStatement): void {
    const from = this.evaluation.expression(node.expression);
    if (from.types.size === 0 && !from.open) return;
    this.evaluation.flow.list(from, "for-in", node);
    this.#assignLoop(node.initializer, STRING);
    const target = api.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]?.name : undefined;
    const symbol = target && this.checker.getSymbolAtLocation(target);
    const keys = from.open || !symbol || !this.evaluation.names.onlyTarget(symbol) ? undefined : enumerated(from);
    if (!keys) {
      this.statement(node.statement);
      return;
    }
    for (const key of keys) {
      this.evaluation.constants.set(symbol!, key);
      this.statement(node.statement);
    }
    this.evaluation.constants.delete(symbol!);
  }
}
