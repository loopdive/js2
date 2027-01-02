// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which expressions of a file are a module, and which members an expression takes of one. */
import { isAssignmentOperator } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";
import { globalMember, globalObjectNames } from "./global-object.js";
import { loaderName, type ModuleStatement, namedMembers, specifierOf, wholeNames } from "./module-statements.js";

/** The module that the global `process` is. */
export const PROCESS = "process";
/** The module that the global `console` is. */
export const CONSOLE = "console";
/** The file that has the global `navigator`; no program can import it. */
export const NAVIGATOR = "internal/navigator";

/** The method of `process` that answers a module. */
export const GET_BUILTIN = "getBuiltinModule";
/** The method of a `Module` that loads it from a text. */
export const RUNS_TEXT = "_compile";

/** `process.getBuiltinModule("node:fs")`, whatever holds the method. */
export function isNamedBuiltin(node: ts.Node): node is NamedBuiltin {
  if (!ts.isCallExpression(node)) return false;
  const { expression, arguments: given } = node;
  const callee = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  return ts.isIdentifier(callee) && callee.text === GET_BUILTIN && !!given[0] && ts.isStringLiteralLike(given[0]);
}
type NamedBuiltin = ts.CallExpression & { readonly arguments: readonly [ts.StringLiteralLike] };

/** Calls that only change their first argument, a module: `ObjectDefineProperties(module.exports, { … })`. */
const CHANGES = /^(defineLazyProperties|absent|absentValues|Object\.?(assign|define|setPrototypeOf|freeze)\w*)$/i;

export const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind);

export const isModuleExports = (node: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(node) && node.expression.getText() === "module" && node.name.text === "exports") ||
  (ts.isIdentifier(node) && node.text === "exports");

/** Whether `node` is the name of a member, or of an import or export, and not a variable. */
export function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent)) return parent.propertyName === node;
  if (ts.isExportSpecifier(parent))
    return parent.parent.parent.moduleSpecifier !== undefined || (parent.propertyName ?? node) !== node;
  return (
    (ts.isTypeElement(parent) ||
      ts.isEnumMember(parent) ||
      ts.isClassElement(parent) ||
      ts.isObjectLiteralElementLike(parent)) &&
    !ts.isShorthandPropertyAssignment(parent) &&
    parent.name === node
  );
}

/** The member an element of an object pattern takes, or undefined where it takes more than one or a computed one. */
export function takenMember(element: ts.BindingElement | ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isSpreadAssignment(element) || (ts.isBindingElement(element) && element.dotDotDotToken)) return undefined;
  const name = (ts.isBindingElement(element) && element.propertyName) || element.name;
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

const NONE: ReadonlySet<string> = new Set();

/** `names` as the members they are of a module, or `"all"` where one of them can reach others. */
const membersNamed = (names: readonly (string | undefined)[]): Set<string> | "all" =>
  names.some((name) => name === undefined || name === "default" || name in Object.prototype)
    ? "all"
    : new Set(names as string[]);

/** The members of an object that `pattern` takes, or `"all"`. */
export function takenMembers(pattern: ts.Expression | ts.BindingName): Set<string> | "all" {
  if (!ts.isObjectBindingPattern(pattern) && !ts.isObjectLiteralExpression(pattern)) return "all";
  const elements = ts.isObjectBindingPattern(pattern) ? pattern.elements : pattern.properties;
  return membersNamed([...elements].map(takenMember));
}

/** `process || {}`: the module where there is one. */
export const hasFallback = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);

/** The values a function returns. */
function returned(declaration: ts.FunctionLikeDeclaration): (ts.Expression | undefined)[] {
  const values: (ts.Expression | undefined)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node)) values.push(node.expression);
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
  };
  if (declaration.body) visit(declaration.body);
  return values;
}

/** The names with one meaning, where `undefined` stands for one that cannot be followed. */
function settled(meanings: ReadonlyMap<string, ReadonlySet<string | undefined>>): Map<string, string> {
  const single = [...meanings].flatMap(([name, ids]) => (ids.size === 1 ? [[name, [...ids][0]] as const] : []));
  return new Map(single.filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function addMeaning(meanings: Map<string, Set<string | undefined>>, name: string, id: string | undefined): void {
  meanings.set(name, (meanings.get(name) ?? new Set()).add(id));
}

/** Whether `name` is a constant of the file for an object that is written there: `const posix = { … }`. */
const holdsObject = (source: ts.SourceFile, name: ts.Expression): boolean =>
  source.statements.some(
    (statement) =>
      ts.isVariableStatement(statement) &&
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
      statement.declarationList.declarations.some(
        ({ name: declared, initializer }) =>
          ts.isIdentifier(declared) &&
          ts.isIdentifier(name) &&
          declared.text === name.text &&
          initializer !== undefined &&
          ts.isObjectLiteralExpression(initializer),
      ),
  );

export const isExported = (node: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;

/**
 * Which of a file's variables hold a module, and which of its functions answer one: `util ??= require('util')`. Scopes
 * are not told apart: a name that stands for two modules, or that other files read, stands for none, and what it is
 * given counts as taken whole.
 */
export class ModuleNames {
  private variables = new Map([[PROCESS, PROCESS]]);
  private loaders = new Map<string, string>();
  private readonly globalObject: ReadonlySet<string>;

  constructor(
    source: ts.SourceFile,
    private readonly id: string,
    private readonly requireName: string,
  ) {
    this.globalObject = globalObjectNames(source);
    const held = new Map<string, Set<string | undefined>>();
    const answered = new Map<string, Set<string | undefined>>();
    for (const statement of source.statements.filter(ts.isImportDeclaration)) {
      for (const name of wholeNames(statement)) addMeaning(held, name, specifierOf(statement));
      const loader = loaderName(statement);
      if (loader !== undefined) addMeaning(answered, loader, specifierOf(statement));
    }
    // The global, unless an import has its name.
    if (!held.has(PROCESS)) addMeaning(held, PROCESS, PROCESS);
    this.variables = settled(held);
    this.loaders = settled(answered);
    const hold = (name: ts.Node, value: ts.Expression): void => {
      const id = this.moduleOf(value);
      if (id !== undefined && ts.isIdentifier(name)) addMeaning(held, name.text, id);
    };
    const functions: ts.FunctionDeclaration[] = [];
    const visit = (node: ts.Node): void => {
      if (isAssignment(node)) {
        hold(node.left, node.right);
        // `module.exports = fs = { … }`
        if (isAssignment(node.right)) hold(node.right.left, node);
        if (isModuleExports(node.left) && holdsObject(source, node.right)) hold(node.right, node.left);
      }
      if (ts.isVariableDeclaration(node)) {
        if (node.initializer) hold(node.name, node.initializer);
        if (ts.isIdentifier(node.name) && isExported(node)) addMeaning(held, node.name.text, undefined);
      }
      if (this.isGlobalProcess(node) && ts.isBindingElement(node) && ts.isIdentifier(node.name))
        addMeaning(held, node.name.text, PROCESS);
      if (ts.isFunctionDeclaration(node)) functions.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    this.variables = settled(held);
    for (const declaration of functions) {
      const name = declaration.name?.text;
      if (name === undefined) continue;
      const followed = name !== requireName && !isExported(declaration);
      for (const value of followed ? returned(declaration) : [undefined])
        addMeaning(answered, name, value && this.moduleOf(value));
    }
    this.loaders = settled(answered);
  }

  /** The id of the module that `node` is. */
  moduleOf(node: ts.Expression): string | undefined {
    if (ts.isParenthesizedExpression(node)) return this.moduleOf(node.expression);
    if (isAssignment(node)) return this.moduleOf(node.right) ?? this.moduleOf(node.left);
    if (hasFallback(node)) return this.moduleOf(node.left);
    if (ts.isIdentifier(node) && isMemberName(node)) return undefined;
    if (isModuleExports(node)) return this.id;
    if (this.isGlobalProcess(node)) return PROCESS;
    if (ts.isIdentifier(node)) return this.variables.get(node.text) ?? (node.text === PROCESS ? PROCESS : undefined);
    if (isNamedBuiltin(node)) return node.arguments[0].text;
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
    const [argument] = node.arguments;
    if (node.expression.text === this.requireName)
      return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
    return this.loaders.get(node.expression.text);
  }

  /** (#9899) Whether `node` is `globalThis.process`, or the element of `const { process } = globalThis`. */
  private isGlobalProcess(node: ts.Node): boolean {
    return globalMember(node, this.globalObject) === PROCESS;
  }

  /** The members of the global `process` that the element `node` of a pattern takes, undefined where it is another's. */
  takenOfProcess(node: ts.BindingElement): ReadonlySet<string> | "all" | undefined {
    if (!this.isGlobalProcess(node)) return undefined;
    if (!ts.isIdentifier(node.name)) return takenMembers(node.name);
    return this.variables.get(node.name.text) === PROCESS ? NONE : "all";
  }

  /** The module that `node`, the name of a function, answers where it is not called: `module.exports = { lazyUtil }`. */
  passedLoader(node: ts.Node): string | undefined {
    if (!ts.isIdentifier(node) || isMemberName(node) || ts.isFunctionDeclaration(node.parent)) return undefined;
    const isCalled = ts.isCallExpression(node.parent) && node.parent.expression === node;
    return isCalled ? undefined : this.loaders.get(node.text);
  }

  /** The members that `statement` takes itself, without those read of the names it gives the module. */
  imported(statement: ModuleStatement): Set<string> | "all" {
    const id = specifierOf(statement);
    if (ts.isImportDeclaration(statement)) {
      const loader = loaderName(statement);
      if (wholeNames(statement).some((name) => this.variables.get(name) !== id)) return "all";
      if (loader !== undefined && this.loaders.get(loader) !== id) return "all";
    }
    return namedMembers(statement);
  }

  /** The members taken of the module `id` where `node`, which is that module, stands. */
  taken(node: ts.Expression, id: string): ReadonlySet<string> | "all" {
    const { parent } = node;
    // What is read of the expression around it counts there.
    if (ts.isParenthesizedExpression(parent) || (hasFallback(parent) && parent.left === node)) return NONE;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return membersNamed([parent.name.text]);
    if (ts.isExpressionStatement(parent)) return NONE;
    if (ts.isBindingElement(parent) && parent.name === node) return NONE;
    if (ts.isCallExpression(parent) && parent.arguments[0] === node && ts.isExpressionStatement(parent.parent))
      return CHANGES.test(parent.expression.getText()) ? NONE : "all";
    if (ts.isVariableDeclaration(parent)) {
      if (parent.name === node) return NONE;
      if (ts.isIdentifier(parent.name)) return this.variables.get(parent.name.text) === id ? NONE : "all";
      return takenMembers(parent.name);
    }
    if (ts.isReturnStatement(parent)) {
      const owner = ts.findAncestor(parent, ts.isFunctionLike);
      const name = owner && ts.isFunctionDeclaration(owner) ? owner.name?.text : undefined;
      return name !== undefined && this.loaders.get(name) === id ? NONE : "all";
    }
    if (isAssignment(parent)) {
      if (parent.left === node) return NONE;
      // `util = require('util')`, `module.exports = posix`
      if (this.moduleOf(parent.left) === id) return this.taken(parent, id);
      if (ts.isIdentifier(parent.left)) return "all";
      const members = takenMembers(parent.left);
      const further = this.taken(parent, id);
      return members === "all" || further === "all" ? "all" : new Set([...members, ...further]);
    }
    // `if (!util)`, `typeof util`, `util === undefined`
    const isTest =
      ts.isIfStatement(parent) ||
      ts.isPrefixUnaryExpression(parent) ||
      ts.isTypeOfExpression(parent) ||
      (ts.isBinaryExpression(parent) && /^[!=]==?$/.test(parent.operatorToken.getText()));
    return isTest ? NONE : "all";
  }
}
