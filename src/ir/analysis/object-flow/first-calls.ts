// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10771) What a body does before any function that it creates can run. Until then its functions are only in its own
 * variables, whatever other code runs:
 *
 *     var { Set } = load(); var Block = class { edge() { return new Edge(this); } }; var Edge = class { … };
 */
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { hasDecorators, isStaticElement } from "../../../shared/class-syntax.js";
import { ts as api } from "../../../ts-api.js";

/** The parts of a body in the order in which they run. */
export interface Parts {
  /** Its function declarations, there from the start. */
  readonly functions: readonly ts.FunctionDeclaration[];
  /** What comes before the first statement that can call a function of the body, or lets other code have one. */
  readonly quiet: readonly ts.Statement[];
  readonly others: readonly ts.Statement[];
}

const known = new WeakMap<ts.Block, Parts>();

export function partsOf(body: ts.Block): Parts {
  if (!known.has(body)) known.set(body, split(body.statements));
  return known.get(body)!;
}

function split(statements: readonly ts.Statement[]): Parts {
  const functions = statements.filter(api.isFunctionDeclaration);
  const inOrder = statements.filter((statement) => !api.isFunctionDeclaration(statement));
  const holders = new Holders(functions);
  const first = inOrder.findIndex((statement) => !holders.keep(statement));
  const end = first < 0 ? inOrder.length : first;
  return { functions, quiet: inOrder.slice(0, end), others: inOrder.slice(end) };
}

/** The names of the body that may hold a function of its own, or an object with one. */
class Holders {
  readonly #names = new Set<string>();

  constructor(functions: readonly ts.FunctionDeclaration[]) {
    for (const { name } of functions) this.#names.add(name!.text);
  }

  /** Whether the functions of the body stay in its variables while `statement` runs. */
  keep(statement: ts.Statement): boolean {
    if (api.isClassDeclaration(statement)) return this.#declares(statement, statement);
    if (!api.isVariableStatement(statement)) return !this.#mentions(statement);
    return statement.declarationList.declarations.every((declaration) =>
      this.#declares(declaration, declaration.initializer),
    );
  }

  #declares({ name }: ts.NamedDeclaration, value: ts.Node | undefined): boolean {
    if (!value || !this.#mentions(value)) return !this.#mentions(name!);
    if (!api.isIdentifier(name!) || !this.#onlyHolds(value)) return false;
    this.#names.add(name.text);
    return true;
  }

  /** Whether evaluating `value` calls nothing with a function of the body. */
  #onlyHolds(value: ts.Node): boolean {
    const node = skipOuterExpressions(value as ts.Expression);
    if (!this.#mentions(node)) return true;
    if (api.isObjectLiteralExpression(node)) return node.properties.every((each) => this.#isPlain(each));
    if (!api.isClassLike(node))
      return api.isIdentifier(node) || api.isFunctionExpression(node) || api.isArrowFunction(node);
    const [heritage] = node.heritageClauses ?? [];
    const isStill = !heritage || heritage.types.every(({ expression }) => this.#onlyHolds(expression));
    return isStill && !hasDecorators(node) && node.members.every((each) => this.#isPlain(each));
  }

  #isPlain(member: ts.ObjectLiteralElementLike | ts.ClassElement): boolean {
    if (member.name && this.#mentions(member.name)) return false;
    if (api.isPropertyAssignment(member)) return this.#onlyHolds(member.initializer);
    if (api.isPropertyDeclaration(member))
      return !isStaticElement(member) || !member.initializer || !this.#mentions(member.initializer);
    return api.isFunctionLike(member) || !this.#mentions(member);
  }

  /** Whether the code can get at such a function by itself. `this` can be a class of the body. */
  #mentions(node: ts.Node): boolean {
    if (api.isIdentifier(node)) return node.text === "eval" || this.#names.has(node.text);
    const { kind } = node;
    if (kind === api.SyntaxKind.ThisKeyword || kind === api.SyntaxKind.SuperKeyword) return true;
    if (api.isFunctionLike(node) || api.isClassLike(node)) return true;
    return api.forEachChild(node, (child) => this.#mentions(child)) === true;
  }
}
