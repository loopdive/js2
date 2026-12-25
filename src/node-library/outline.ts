// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The pieces of one file of Node's `lib/` that can be left out by themselves, and what each of them uses. */
import { isAssignmentOperator } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** By a module's id: the members read of it, or `"all"` where it is used as a value. */
export type ModuleUses = Map<string, Set<string> | "all">;

export interface Uses {
  readonly names: Set<string>;
  /** Identifiers and strings in capitals: an error is known by its code. */
  readonly words: Set<string>;
  readonly modules: ModuleUses;
}

export interface Unit {
  readonly range: ts.TextRange;
  readonly uses: Uses;
  /** The unit it is a part of: the declaration around a name, the object around an export. */
  readonly within?: Unit;
}

export interface FileOutline {
  readonly units: readonly Unit[];
  /** Those that run whenever the file loads. */
  readonly effects: readonly Unit[];
  /** By a top-level name: its declaration and the statements that only fill it in. */
  readonly byName: ReadonlyMap<string, readonly Unit[]>;
  /** By an error's code: `E('ERR_X', …)`. */
  readonly byWord: ReadonlyMap<string, readonly Unit[]>;
  readonly exports: ReadonlyMap<string, Unit>;
}

/** Calls that only change their first argument. */
const FILLS_IN = /^Object(Assign|DefineProperties|DefineProperty|Freeze|SetPrototypeOf)$/;

const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind);

const isModuleExports = (node: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(node) && node.expression.getText() === "module" && node.name.text === "exports") ||
  (ts.isIdentifier(node) && node.text === "exports");

/** Whether `node` is the name of a member and not a variable. */
function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (
    (ts.isPropertyAssignment(parent) || ts.isClassElement(parent) || ts.isObjectLiteralElementLike(parent)) &&
    !ts.isShorthandPropertyAssignment(parent) &&
    parent.name === node
  );
}

/** The members of an object that `pattern` takes, or `"all"`. */
function takenMembers(pattern: ts.Expression | ts.BindingName): Set<string> | "all" {
  if (ts.isObjectBindingPattern(pattern))
    return pattern.elements.some(({ dotDotDotToken }) => dotDotDotToken)
      ? "all"
      : new Set(pattern.elements.map(({ propertyName, name }) => (propertyName ?? name).getText()));
  if (ts.isObjectLiteralExpression(pattern) && !pattern.properties.some(ts.isSpreadAssignment))
    return new Set(pattern.properties.map(({ name }) => name!.getText()));
  return "all";
}

/** Which of a file's variables hold a module, and which of its functions answer one: `util ??= require('util')`. */
class ModuleNames {
  readonly variables = new Map<string, string>();
  readonly loaders = new Map<string, string>();

  constructor(
    source: ts.SourceFile,
    private readonly requireName: string,
  ) {
    const loaded = new Map<string, Set<string>>();
    const hold = (name: ts.Node, value: ts.Expression): void => {
      const id = this.moduleOf(value);
      if (id !== undefined && ts.isIdentifier(name))
        loaded.set(name.text, (loaded.get(name.text) ?? new Set()).add(id));
    };
    const functions: [string, ts.FunctionLikeDeclaration][] = [];
    const visit = (node: ts.Node): void => {
      if (isAssignment(node)) hold(node.left, node.right);
      if (ts.isVariableDeclaration(node) && node.initializer) hold(node.name, node.initializer);
      if (ts.isFunctionDeclaration(node) && node.name) functions.push([node.name.text, node]);
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const [name, ids] of loaded) if (ids.size === 1) this.variables.set(name, [...ids][0]!);
    for (const [name, declaration] of functions) {
      const answered = new Set(returned(declaration).map((value) => value && this.moduleOf(value)));
      const [id] = answered;
      if (answered.size === 1 && id !== undefined) this.loaders.set(name, id);
    }
  }

  /** The id of the module that `node` is. */
  moduleOf(node: ts.Expression): string | undefined {
    if (ts.isParenthesizedExpression(node)) return this.moduleOf(node.expression);
    if (isAssignment(node)) return this.moduleOf(node.right);
    if (ts.isIdentifier(node)) return this.variables.get(node.text);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
    const [argument] = node.arguments;
    if (node.expression.text === this.requireName)
      return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
    return this.loaders.get(node.expression.text);
  }
}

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

class Outliner {
  private readonly source: ts.SourceFile;
  private readonly modules: ModuleNames;
  readonly units: Unit[] = [];
  readonly effects: Unit[] = [];
  readonly byName = new Map<string, Unit[]>();
  readonly byWord = new Map<string, Unit[]>();
  readonly exports = new Map<string, Unit>();
  /** The top-level names whose value is the file's own, so that a statement about one is about nothing else. */
  private readonly ownNames = new Set<string>();

  constructor(
    private readonly id: string,
    text: string,
    requireName: string,
  ) {
    this.source = ts.createSourceFile(`${id}.js`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    this.modules = new ModuleNames(this.source, requireName);
    for (const statement of this.source.statements) this.declaration(statement);
    for (const statement of this.source.statements)
      if (
        !ts.isFunctionDeclaration(statement) &&
        !ts.isClassDeclaration(statement) &&
        !ts.isVariableStatement(statement)
      )
        this.statement(statement);
  }

  private unit(range: ts.TextRange, nodes: readonly ts.Node[], within?: Unit): Unit {
    const uses: Uses = { names: new Set(), words: new Set(), modules: new Map() };
    for (const node of nodes) this.scan(node, uses);
    const unit = { range, uses, within };
    this.units.push(unit);
    return unit;
  }

  private static file(index: Map<string, Unit[]>, key: string, unit: Unit): void {
    index.set(key, [...(index.get(key) ?? []), unit]);
  }

  private declaration(statement: ts.Statement): void {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      this.ownNames.add(statement.name!.text);
      Outliner.file(this.byName, statement.name!.text, this.unit(statement, [statement]));
    } else if (ts.isVariableStatement(statement)) {
      const { declarations } = statement.declarationList;
      const [first] = declarations;
      if (declarations.length === 1 && ts.isObjectBindingPattern(first!.name) && takenMembers(first!.name) !== "all")
        this.destructuring(statement, first!.name, first!.initializer!);
      else {
        const unit = this.unit(statement, [statement]);
        const name = (binding: ts.BindingName): void => {
          if (!ts.isIdentifier(binding)) {
            for (const element of binding.elements) if (ts.isBindingElement(element)) name(element.name);
          } else {
            if (!this.modules.variables.has(binding.text)) this.ownNames.add(binding.text);
            Outliner.file(this.byName, binding.text, unit);
          }
        };
        for (const declaration of declarations) name(declaration.name);
        // `const QueryString = module.exports = { … }`
        if (declarations.some(({ initializer }) => initializer && isAssignment(initializer))) this.effects.push(unit);
      }
    }
  }

  /** `const { a, b: { c } } = <value>`: each of `a` and `b` for itself. */
  private destructuring(statement: ts.Statement, pattern: ts.ObjectBindingPattern, value: ts.Expression): void {
    const module = this.modules.moduleOf(value);
    const whole = this.unit(statement, module === undefined ? [value] : []);
    if (module !== undefined) whole.uses.modules.set(module, new Set());
    for (const element of pattern.elements) {
      const unit = this.unit(this.listed(element), [element], whole);
      if (module !== undefined)
        unit.uses.modules.set(module, new Set([(element.propertyName ?? element.name).getText()]));
      const name = (binding: ts.BindingName): void => {
        if (ts.isIdentifier(binding)) Outliner.file(this.byName, binding.text, unit);
        else for (const inner of binding.elements) if (ts.isBindingElement(inner)) name(inner.name);
      };
      name(element.name);
    }
  }

  /** An element of a list with the comma behind it. */
  private listed(element: ts.Node): ts.TextRange {
    const rest = /^\s*,/.exec(this.source.text.slice(element.end));
    return { pos: element.pos, end: element.end + (rest?.[0].length ?? 0) };
  }

  private statement(statement: ts.Statement): void {
    const expression = ts.isExpressionStatement(statement) ? statement.expression : undefined;
    if (expression && isAssignment(expression) && isModuleExports(expression.left)) {
      const { right } = expression;
      if (ts.isObjectLiteralExpression(right) && this.exportedObject(statement, right)) return;
    }
    const unit = this.unit(statement, [statement]);
    const code = expression && this.errorCode(expression);
    const filled = expression && this.filledIn(expression);
    if (code !== undefined) Outliner.file(this.byWord, code, unit);
    else if (filled) for (const name of filled) Outliner.file(this.byName, name, unit);
    else if (expression && isAssignment(expression) && this.exportedMember(expression.left))
      this.exports.set(this.exportedMember(expression.left)!, unit);
    else this.effects.push(unit);
  }

  /** `module.exports = { a, b() {} }`, unless its members ask for each other through `this`. */
  private exportedObject(statement: ts.Statement, object: ts.ObjectLiteralExpression): boolean {
    const usesThis = (node: ts.Node): boolean =>
      node.kind === ts.SyntaxKind.ThisKeyword || (ts.forEachChild(node, usesThis) ?? false);
    if (object.properties.some(ts.isSpreadAssignment) || usesThis(object)) return false;
    const named = object.properties.filter(({ name }) => name && !ts.isComputedPropertyName(name));
    const whole = this.unit(
      statement,
      object.properties.filter((property) => !named.includes(property)),
    );
    this.effects.push(whole);
    for (const property of named) {
      const name = property.name as ts.Identifier | ts.StringLiteral;
      const unit = this.unit(this.listed(property), [property], whole);
      const known = this.exports.get(name.text);
      // A getter and its setter.
      if (known) for (const used of known.uses.names) unit.uses.names.add(used);
      if (known || name.text === "__proto__") this.effects.push(...(known ? [known, unit] : [unit]));
      this.exports.set(name.text, unit);
    }
    return true;
  }

  /** `module.exports.x` and `exports.x`. */
  private exportedMember(target: ts.Expression): string | undefined {
    return ts.isPropertyAccessExpression(target) && isModuleExports(target.expression) ? target.name.text : undefined;
  }

  private errorCode(expression: ts.Expression): string | undefined {
    if (!ts.isCallExpression(expression) || expression.expression.getText() !== "E") return undefined;
    const [code] = expression.arguments;
    return code && ts.isStringLiteral(code) ? code.text : undefined;
  }

  /** The file's own top-level names that `expression` changes and nothing else. */
  private filledIn(expression: ts.Expression): string[] | undefined {
    const targets: ts.Expression[] = [];
    let value = expression;
    for (; isAssignment(value); value = value.right) targets.push(value.left);
    if (targets.length === 0 && ts.isCallExpression(value) && FILLS_IN.test(value.expression.getText()))
      targets.push(value.arguments[0]!);
    const names = targets.map((target) => {
      let root = target;
      while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
      return ts.isIdentifier(root) && this.ownNames.has(root.text) ? root.text : undefined;
    });
    return names.length > 0 && names.every((name) => name !== undefined) ? names : undefined;
  }

  private scan(node: ts.Node, uses: Uses): void {
    const visit = (child: ts.Node): void => {
      const module = ts.isExpression(child) ? this.modules.moduleOf(child) : undefined;
      if (module !== undefined && !isAssignment(child)) this.members(uses, module, this.taken(child as ts.Expression));
      const own = ts.isPropertyAccessExpression(child) ? this.exportedMember(child) : undefined;
      if (own !== undefined) this.members(uses, this.id, new Set([own]));
      this.lazyExports(child, uses);
      if (ts.isIdentifier(child) && !isMemberName(child)) uses.names.add(child.text);
      if ((ts.isIdentifier(child) || ts.isStringLiteralLike(child)) && /^[A-Z][A-Z0-9_]+$/.test(child.text))
        uses.words.add(child.text);
      ts.forEachChild(child, visit);
    };
    visit(node);
  }

  private members(uses: Uses, id: string, members: Set<string> | "all"): void {
    const known = uses.modules.get(id);
    uses.modules.set(id, members === "all" || known === "all" ? "all" : new Set([...(known ?? []), ...members]));
  }

  /** `defineLazyProperties(module.exports, '<id>', ['<member>'])`. */
  private lazyExports(node: ts.Node, uses: Uses): void {
    if (!ts.isCallExpression(node) || node.expression.getText() !== "defineLazyProperties") return;
    const [, id, members] = node.arguments;
    if (id && ts.isStringLiteralLike(id))
      this.members(
        uses,
        id.text,
        members && ts.isArrayLiteralExpression(members) && members.elements.every(ts.isStringLiteralLike)
          ? new Set(members.elements.map((member) => (member as ts.StringLiteral).text))
          : "all",
      );
  }

  /** The members taken of a module where `node`, which is that module, stands. */
  private taken(node: ts.Expression): Set<string> | "all" {
    const { parent } = node;
    const none = new Set<string>();
    if (ts.isParenthesizedExpression(parent)) return none;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return new Set([parent.name.text]);
    // `if (!util)`, `util === undefined`; the name of the variable itself.
    if (ts.isIfStatement(parent) || ts.isPrefixUnaryExpression(parent) || ts.isExpressionStatement(parent)) return none;
    if (ts.isVariableDeclaration(parent)) {
      if (parent.name === node || ts.isIdentifier(parent.name)) return none;
      return takenMembers(parent.name);
    }
    if (ts.isReturnStatement(parent)) {
      const owner = ts.findAncestor(parent, ts.isFunctionLike);
      const loads = owner && ts.isFunctionDeclaration(owner) && owner.name && this.modules.loaders.has(owner.name.text);
      return loads ? none : "all";
    }
    if (isAssignment(parent)) {
      if (parent.left === node) return none;
      if (!ts.isIdentifier(parent.left)) return takenMembers(parent.left);
      return this.modules.variables.has(parent.left.text) ? this.taken(parent) : "all";
    }
    if (ts.isBinaryExpression(parent) && /^[!=]==?$/.test(parent.operatorToken.getText())) return none;
    // `x.util`, `{ util: 1 }`.
    if (ts.isIdentifier(node) && isMemberName(node)) return none;
    return "all";
  }
}

/** `text`, the file `id`, which asks for modules by calling `requireName`. */
export const outlineOf = (id: string, text: string, requireName = "require"): FileOutline =>
  new Outliner(id, text, requireName);
