// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Walks the statements of the code that can run.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isGlobalObject } from "./built-ins.js";
import { clausesThatRun } from "./conditions.js";
import type { Evaluation } from "./evaluation.js";
import { join, type Known, NONE, objectsOf, open, STRING, UNDEFINED } from "./known.js";
import { enumerated, listedNames, textOfNames, withPrototypes } from "./listed-names.js";
import type { Key } from "./objects.js";
import { isFunction } from "./source-index.js";
import { runsInOrder } from "./start-up.js";
import { storeWhereMissing } from "./store-where-missing.js";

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
    } else if (api.isModuleDeclaration(node)) {
      // (#9910) A class or function of the same name gets what the namespace exports.
      this.evaluation.names.bind(this.checker.getSymbolAtLocation(node.name), open("namespace", node));
      api.forEachChild(node, this.statement);
    } else if (api.isVariableDeclaration(node)) {
      if (node.initializer) this.evaluation.stores.assign(node.name, this.evaluation.expression(node.initializer));
    } else if (api.isReturnStatement(node))
      this.evaluation.place.fn?.result.add(node.expression ? this.evaluation.expression(node.expression) : UNDEFINED);
    else if (api.isIfStatement(node)) this.#if(node);
    else if (api.isSwitchStatement(node)) this.#switch(node);
    else if (api.isThrowStatement(node)) this.evaluation.flow.thrown.add(this.evaluation.expression(node.expression));
    else if (api.isForInStatement(node)) this.#forIn(node);
    else if (api.isForOfStatement(node)) {
      const { flow, valueHere } = this.evaluation;
      const values = this.evaluation.expression(node.expression);
      this.#assignLoop(node.initializer, flow.iterate(values, node, { isAwaited: node.awaitModifier !== undefined }));
      const names = listedNames(node.expression, valueHere);
      this.#eachTurn(node, names && flow.givesElements(values, node) ? names : undefined);
    } else if (api.isWithStatement(node)) {
      this.evaluation.stores.scopeObjects.add(this.evaluation.expression(node.expression));
      this.statement(node.statement);
    } else if (api.isTryStatement(node)) this.#try(node);
    else if (api.isLabeledStatement(node)) this.statement(node.statement);
    else if (api.isExportDeclaration(node)) this.#exports(node);
    else if (api.isExportAssignment(node)) this.evaluation.exportDefault(node);
    else if (api.isBreakOrContinueStatement(node) || api.isImportDeclaration(node)) return;
    else if (api.isExpression(node)) this.evaluation.expression(node);
    else if (api.isBlock(node) && runsInOrder(node)) node.statements.forEach(this.atTop);
    else api.forEachChild(node, this.statement);
  };

  #if(node: ts.IfStatement): void {
    this.evaluation.expression(node.expression);
    const holds = this.evaluation.decided(node.expression);
    const store = storeWhereMissing(node);
    if (holds !== false && (!store || store.canRun(this.evaluation.valueOf(store.tested))))
      this.statement(node.thenStatement);
    if (holds !== true && node.elseStatement) this.statement(node.elseStatement);
  }

  #switch(node: ts.SwitchStatement): void {
    const { clauses } = node.caseBlock;
    this.evaluation.expression(node.expression);
    for (const clause of clauses) if (api.isCaseClause(clause)) this.evaluation.expression(clause.expression);
    const running = clausesThatRun(node, this.evaluation.valueOf(node.expression));
    // All clauses have the functions of each.
    for (const clause of clauses)
      clause.statements.filter((each) => running.includes(clause) || declaresFunction(each)).forEach(this.statement);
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
      const { thrown, builtIns, audit } = this.evaluation.flow;
      const shared = (audit && awaits(tryBlock) && audit.shared(catchClause)) || NONE;
      const error = join(thrown, builtIns.error(catchClause), shared);
      this.evaluation.stores.assign(catchClause.variableDeclaration.name, error);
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
    const names = enumerated(from);
    this.#assignLoop(node.initializer, textOfNames(withPrototypes(from), this.evaluation.flow));
    // (#9859) Some hosts have globals that `for … in` gives.
    const isOfHost =
      this.evaluation.flow.audit?.listsReach && objectsOf(from).some((each) => [...each.chain()].some(isGlobalObject));
    this.#eachTurn(node, isOfHost ? undefined : names);
  }

  /** The body once for each of the names that the loop gives its variable, where nothing else gives it one. */
  #eachTurn(node: ts.ForInOrOfStatement, names: ReadonlySet<Key> | undefined): void {
    const { flow, guardsKeys } = this.evaluation;
    const target = api.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]?.name : undefined;
    const variable = target && this.checker.getSymbolAtLocation(target);
    const isFollowed = names && !guardsKeys && variable && this.evaluation.names.onlyTarget(variable);
    const turns = isFollowed ? [...names].map((name) => flow.contexts.ofTurn(node, variable, name)) : [undefined];
    for (const turn of new Set(turns))
      if (turn) flow.contexts.within(turn, () => this.statement(node.statement));
      else this.statement(node.statement);
  }
}

/** Whether it declares a function, also behind labels. */
const declaresFunction = (node: ts.Statement): boolean =>
  api.isLabeledStatement(node) ? declaresFunction(node.statement) : api.isFunctionDeclaration(node);

/** The code waits for a promise, apart from functions in it. */
const awaits = (node: ts.Node): boolean =>
  api.isAwaitExpression(node) ||
  (api.isForOfStatement(node) && node.awaitModifier !== undefined) ||
  (!isFunction(node) && api.forEachChild(node, awaits) === true);
