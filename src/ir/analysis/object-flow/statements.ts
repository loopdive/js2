// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) Walks the statements of the code that can run.
import { ts } from "../../../ts-api.js";
import type { Evaluation } from "./evaluation.js";
import { isPrimitive, join, type Known, STRING, UNDEFINED } from "./known.js";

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

  readonly statement = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) {
      if (node.body)
        this.evaluation.names.bind(
          node.name && this.checker.getSymbolAtLocation(node.name),
          this.evaluation.definitions.function(node),
        );
      if (node.body && !node.name) this.evaluation.flow.outside.handOut(this.evaluation.definitions.function(node));
    } else if (ts.isClassDeclaration(node)) this.evaluation.definitions.class(node);
    else if (ts.isVariableDeclaration(node)) {
      if (node.initializer) this.evaluation.stores.assign(node.name, this.evaluation.expression(node.initializer));
    } else if (ts.isReturnStatement(node))
      this.evaluation.place.fn?.result.add(node.expression ? this.evaluation.expression(node.expression) : UNDEFINED);
    else if (ts.isThrowStatement(node)) this.evaluation.flow.thrown.add(this.evaluation.expression(node.expression));
    else if (ts.isForInStatement(node)) this.#forIn(node);
    else if (ts.isForOfStatement(node)) {
      const values = this.evaluation.expression(node.expression);
      this.#assignLoop(
        node.initializer,
        this.evaluation.flow.iterate(values, node, { isAwaited: node.awaitModifier !== undefined }),
      );
      this.statement(node.statement);
    } else if (ts.isWithStatement(node)) {
      this.evaluation.stores.scopeObjects.add(this.evaluation.expression(node.expression));
      this.statement(node.statement);
    } else if (ts.isTryStatement(node)) this.#try(node);
    else if (ts.isLabeledStatement(node)) this.statement(node.statement);
    else if (ts.isExportDeclaration(node)) this.#exports(node);
    else if (ts.isExportAssignment(node)) this.evaluation.flow.exported(this.evaluation.expression(node.expression));
    else if (ts.isBreakOrContinueStatement(node) || ts.isImportDeclaration(node)) return;
    else if (ts.isExpression(node)) this.evaluation.expression(node);
    else ts.forEachChild(node, this.statement);
  };

  #exports({ exportClause, moduleSpecifier }: ts.ExportDeclaration): void {
    if (moduleSpecifier || !exportClause || !ts.isNamedExports(exportClause)) return;
    for (const { propertyName, name } of exportClause.elements) {
      const local = propertyName ?? name;
      const symbol = this.checker.getExportSpecifierLocalTargetSymbol(local.parent as ts.ExportSpecifier);
      this.evaluation.flow.exported(this.evaluation.names.read(symbol, local as ts.Identifier));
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
    if (ts.isVariableDeclarationList(target))
      for (const { name } of target.declarations) this.evaluation.stores.assign(name, value);
    else this.evaluation.stores.assign(target, value);
  }

  #forIn(node: ts.ForInStatement): void {
    const from = this.evaluation.expression(node.expression);
    if (from.types.size === 0 && !from.open) return;
    this.evaluation.flow.uses.add(from, "keys are observed", "for in");
    this.#assignLoop(node.initializer, STRING);
    const target = ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0]?.name : undefined;
    const symbol = target && this.checker.getSymbolAtLocation(target);
    const keys = from.open || !symbol || !this.evaluation.names.isWrittenOnce(symbol) ? undefined : enumerated(from);
    if (!keys) this.statement(node.statement);
    for (const key of keys ?? []) {
      this.evaluation.constants.set(symbol!, key);
      this.statement(node.statement);
    }
    this.evaluation.constants.delete(symbol!);
  }
}
