// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The pieces of one file of Node's `lib/` that can be left out by themselves, and what each of them uses. */
import { LOADER_EXPORT } from "../cjs-module-loader.js";
import { isAssignmentOperator } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** By a module's id: the members read of it, or `"all"` where it is used as a value. */
export type ModuleUses = Map<string, ReadonlySet<string> | "all">;

/** The module that the global `process` is. */
export const PROCESS = "process";

/** Stands for the binding of `internalBinding(name)`. */
export const ANY_BINDING = "(any binding)";

export interface Uses {
  readonly names: Set<string>;
  /** Identifiers and strings in capitals: an error is known by its code. */
  readonly words: Set<string>;
  readonly modules: ModuleUses;
  /** The bindings it asks for, {@link ANY_BINDING} for a computed name. */
  readonly bindings: Set<string>;
}

export interface Unit {
  readonly range: ts.TextRange;
  readonly uses: Uses;
  /** The unit it is a part of: the declaration around a name, the object around an export. */
  readonly within?: Unit;
}

/** Adds `members` of the module `id` to `uses`. */
export function addUse(uses: ModuleUses, id: string, members: ReadonlySet<string> | "all"): void {
  const known = uses.get(id);
  uses.set(id, members === "all" || known === "all" ? "all" : new Set([...(known ?? []), ...members]));
}

export interface FileOutline {
  readonly units: readonly Unit[];
  /** Those that run whenever the file loads. */
  readonly effects: readonly Unit[];
  /** By a top-level name: its declaration and the statements that only fill it in. */
  readonly byName: ReadonlyMap<string, readonly Unit[]>;
  /** By an error's code: `E('ERR_X', …)`. */
  readonly byWord: ReadonlyMap<string, readonly Unit[]>;
  /** By an exported member: the statement or the element that makes it, or both of a getter and a setter. */
  readonly exports: ReadonlyMap<string, readonly Unit[]>;
}

/** Calls that only change their first argument, a module: `ObjectDefineProperties(module.exports, { … })`. */
const CHANGES = /^(defineLazyProperties|absent|absentValues|Object\.?(assign|define|setPrototypeOf|freeze)\w*)$/i;

/** Calls that only change their first argument, and do nothing where that is not used. */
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

/** The member an element of an object pattern takes, or undefined where it takes more than one or a computed one. */
function takenMember(element: ts.BindingElement | ts.ObjectLiteralElementLike): string | undefined {
  if (ts.isSpreadAssignment(element) || (ts.isBindingElement(element) && element.dotDotDotToken)) return undefined;
  const name = (ts.isBindingElement(element) && element.propertyName) || element.name;
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

/** The members of an object that `pattern` takes, or `"all"`. */
function takenMembers(pattern: ts.Expression | ts.BindingName): Set<string> | "all" {
  if (!ts.isObjectBindingPattern(pattern) && !ts.isObjectLiteralExpression(pattern)) return "all";
  const elements = ts.isObjectBindingPattern(pattern) ? pattern.elements : pattern.properties;
  const members = [...elements].map(takenMember);
  return members.includes(undefined) ? "all" : new Set(members as string[]);
}

/** `process || {}`: the module where there is one. */
const hasFallback = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) &&
  (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken);

/** The variables that `name` declares. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isBindingElement(element) ? boundNames(element.name) : []));
}

/** Whether `value` is an object nothing else holds, so that a statement which fills it in is about it alone. */
const isNewObject = (value: ts.Expression): boolean =>
  ts.isFunctionLike(value) ||
  ts.isClassExpression(value) ||
  ts.isObjectLiteralExpression(value) ||
  ts.isArrayLiteralExpression(value) ||
  ts.isNewExpression(value);

type ModuleStatement = ts.ImportDeclaration | ts.ExportDeclaration;

const specifierOf = ({ moduleSpecifier }: ModuleStatement): string | undefined =>
  moduleSpecifier && (moduleSpecifier as ts.StringLiteral).text;

/** The names an import gives the module as a whole: of js2's modules of Node, the default is that too. */
function wholeNames({ importClause }: ts.ImportDeclaration): string[] {
  const bindings = importClause?.namedBindings;
  const named = bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
  return [
    importClause?.name,
    bindings && ts.isNamespaceImport(bindings) ? bindings.name : undefined,
    ...named.filter(({ propertyName }) => propertyName?.text === "default").map(({ name }) => name),
  ].flatMap((name) => name?.text ?? []);
}

/** The members that `import { a } from` and `export { a } from` name; `export * from` takes all. */
function namedMembers(statement: ModuleStatement): Set<string> | "all" {
  const names = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
  if (ts.isExportDeclaration(statement) && !(names && ts.isNamedExports(names))) return "all";
  const elements = names && (ts.isNamedImports(names) || ts.isNamedExports(names)) ? [...names.elements] : [];
  const members = elements.map(({ propertyName, name }) => (propertyName ?? name).text);
  if (ts.isExportDeclaration(statement) && members.includes("default")) return "all";
  return new Set(members.filter((name) => name !== "default" && name !== LOADER_EXPORT));
}

/** Which of a file's variables hold a module, and which of its functions answer one: `util ??= require('util')`. */
class ModuleNames {
  readonly variables = new Map<string, string>();
  readonly loaders = new Map<string, string>();

  constructor(
    source: ts.SourceFile,
    private readonly id: string,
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
      if (ts.isImportDeclaration(node)) {
        for (const name of wholeNames(node)) this.variables.set(name, specifierOf(node)!);
        this.importLoader(node);
      }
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

  /** `import { __cjs_load as f } from "util"`, which a `require` became (`cjs-module-loader.ts`). */
  private importLoader(statement: ts.ImportDeclaration): void {
    const bindings = statement.importClause?.namedBindings;
    for (const { propertyName, name } of bindings && ts.isNamedImports(bindings) ? bindings.elements : [])
      if (propertyName?.text === LOADER_EXPORT) this.loaders.set(name.text, specifierOf(statement)!);
  }

  /** The id of the module that `node` is. */
  moduleOf(node: ts.Expression): string | undefined {
    if (ts.isParenthesizedExpression(node)) return this.moduleOf(node.expression);
    if (isAssignment(node)) return this.moduleOf(node.right) ?? this.moduleOf(node.left);
    if (hasFallback(node)) return this.moduleOf(node.left);
    if (ts.isIdentifier(node) && isMemberName(node)) return undefined;
    if (isModuleExports(node)) return this.id;
    if (ts.isIdentifier(node)) return this.variables.get(node.text) ?? (node.text === "process" ? PROCESS : undefined);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
    const [argument] = node.arguments;
    if (node.expression.text === this.requireName)
      return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
    return this.loaders.get(node.expression.text);
  }
}

/** What `node` asks for as `internalBinding('x')`, or `library.internalBinding("x")` in js2's own part. */
function askedBinding(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const { expression, arguments: given } = node;
  const callee = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  if (!ts.isIdentifier(callee) || callee.text !== "internalBinding") return undefined;
  const [name] = given;
  return name && ts.isStringLiteralLike(name) ? name.text : ANY_BINDING;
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
  readonly exports = new Map<string, Unit[]>();
  /** The top-level names whose value is an object of the file's own ({@link isNewObject}). */
  private readonly ownObjects = new Set<string>();

  constructor(
    private readonly id: string,
    text: string,
    requireName: string,
  ) {
    const name = /\.[cm]?[jt]sx?$/.test(id) ? id : `${id}.js`;
    this.source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    this.modules = new ModuleNames(this.source, id, requireName);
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
    const uses: Uses = { names: new Set(), words: new Set(), modules: new Map(), bindings: new Set() };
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
      // A program's own file can have `export default function () {}`.
      const name = statement.name?.text ?? "default";
      this.ownObjects.add(name);
      Outliner.file(this.byName, name, this.unit(statement, [statement]));
    } else if (ts.isVariableStatement(statement)) {
      const { declarations } = statement.declarationList;
      const [first] = declarations;
      if (declarations.length === 1 && ts.isObjectBindingPattern(first!.name) && takenMembers(first!.name) !== "all")
        this.destructuring(statement, first!.name, first!.initializer!);
      else {
        const unit = this.unit(statement, [statement]);
        for (const { name, initializer } of declarations) {
          for (const bound of boundNames(name)) Outliner.file(this.byName, bound, unit);
          const isConstant = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
          if (isConstant && initializer && isNewObject(initializer) && ts.isIdentifier(name))
            this.ownObjects.add(name.text);
        }
        // `const QueryString = module.exports = { … }`
        if (declarations.some(({ initializer }) => initializer && isAssignment(initializer))) this.effects.push(unit);
      }
    }
  }

  /** `const { a, b: { c } } = <value>`: each of `a` and `b` for itself. */
  private destructuring(statement: ts.Statement, pattern: ts.ObjectBindingPattern, value: ts.Expression): void {
    const module = this.modules.moduleOf(value);
    const whole = this.unit(statement, module === undefined ? [value] : []);
    if (module !== undefined) {
      whole.uses.modules.set(module, new Set());
      // `const { a } = util`, `const { a } = lazyUtil()`
      const holder = ts.isCallExpression(value) ? value.expression : value;
      if (ts.isIdentifier(holder)) whole.uses.names.add(holder.text);
    }
    for (const element of pattern.elements) {
      const unit = this.unit(this.listed(element), [element], whole);
      if (module !== undefined) unit.uses.modules.set(module, new Set([takenMember(element)!]));
      for (const name of boundNames(element.name)) Outliner.file(this.byName, name, unit);
    }
  }

  /** An element of a list with the comma behind it. */
  private listed(element: ts.Node): ts.TextRange {
    const rest = /^(?:\s|\/\*[\s\S]*?\*\/|\/\/.*)*,/.exec(this.source.text.slice(element.end));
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
    const changed = expression && this.changed(expression);
    if (code !== undefined) Outliner.file(this.byWord, code, unit);
    else if (changed) for (const [index, name] of changed) Outliner.file(index, name, unit);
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
      if (name.text === "__proto__") this.effects.push(unit);
      Outliner.file(this.exports, name.text, unit);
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

  /** The top-level names and the exports that `expression` changes, unless it does more. */
  private changed(expression: ts.Expression): (readonly [Map<string, Unit[]>, string])[] | undefined {
    const targets: ts.Expression[] = [];
    let value = expression;
    for (; isAssignment(value); value = value.right) targets.push(value.left);
    if (targets.length === 0 && ts.isCallExpression(value) && FILLS_IN.test(value.expression.getText()))
      targets.push(value.arguments[0]!);
    const changed = targets.map((target) => {
      const member = this.exportedMember(target);
      if (member !== undefined && isAssignment(expression)) return [this.exports, member] as const;
      let root = target;
      while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) root = root.expression;
      if (!ts.isIdentifier(root)) return undefined;
      // `x = 1` says something about `x` alone, whatever it held.
      const isOwn =
        this.ownObjects.has(root.text) || (root === target && isAssignment(expression) && this.byName.has(root.text));
      return isOwn ? ([this.byName, root.text] as const) : undefined;
    });
    return changed.length > 0 && !changed.includes(undefined)
      ? (changed as (readonly [Map<string, Unit[]>, string])[])
      : undefined;
  }

  private scan(node: ts.Node, uses: Uses): void {
    const visit = (child: ts.Node): void => {
      if (ts.isImportDeclaration(child) || (ts.isExportDeclaration(child) && child.moduleSpecifier)) {
        addUse(uses.modules, specifierOf(child)!, namedMembers(child));
        return;
      }
      const module = ts.isExpression(child) ? this.modules.moduleOf(child) : undefined;
      if (module !== undefined && !isAssignment(child))
        addUse(uses.modules, module, this.taken(child as ts.Expression));
      // A function of the exports that calls another: `return this.b()`.
      if (ts.isPropertyAccessExpression(child) && child.expression.kind === ts.SyntaxKind.ThisKeyword)
        addUse(uses.modules, this.id, new Set([child.name.text]));
      this.loaderValue(child, uses);
      this.lazyExports(child, uses);
      const binding = askedBinding(child);
      if (binding !== undefined) uses.bindings.add(binding);
      if (ts.isIdentifier(child) && !isMemberName(child)) uses.names.add(child.text);
      if ((ts.isIdentifier(child) || ts.isStringLiteralLike(child)) && /^[A-Z][A-Z0-9_]+$/.test(child.text))
        uses.words.add(child.text);
      ts.forEachChild(child, visit);
    };
    visit(node);
  }

  /** A function that answers a module, where it is not called: `module.exports = { lazyUtil }`. */
  private loaderValue(node: ts.Node, uses: Uses): void {
    const module = ts.isIdentifier(node) && !isMemberName(node) ? this.modules.loaders.get(node.text) : undefined;
    if (module === undefined || ts.isFunctionDeclaration(node.parent)) return;
    if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) addUse(uses.modules, module, "all");
  }

  /** `defineLazyProperties(module.exports, '<id>', ['<member>'])`. */
  private lazyExports(node: ts.Node, uses: Uses): void {
    if (!ts.isCallExpression(node) || node.expression.getText() !== "defineLazyProperties") return;
    const [, id, members] = node.arguments;
    if (id && ts.isStringLiteralLike(id))
      addUse(
        uses.modules,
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
    if (ts.isParenthesizedExpression(parent) || (hasFallback(parent) && parent.left === node)) return none;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return new Set([parent.name.text]);
    // `if (!util)`, `typeof util`, `util === undefined`; the name of the variable itself.
    if (ts.isCallExpression(parent) && parent.arguments[0] === node && ts.isExpressionStatement(parent.parent))
      if (CHANGES.test(parent.expression.getText())) return none;
    if (ts.isIfStatement(parent) || ts.isPrefixUnaryExpression(parent) || ts.isTypeOfExpression(parent)) return none;
    if (ts.isExpressionStatement(parent)) return none;
    if (ts.isVariableDeclaration(parent)) {
      if (parent.name === node) return none;
      if (ts.isIdentifier(parent.name)) return this.modules.variables.has(parent.name.text) ? none : "all";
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

/** What a file of a program takes of the modules that it imports or requires. */
export function moduleUsesOf(name: string, text: string): ModuleUses {
  const all: ModuleUses = new Map();
  for (const { uses } of outlineOf(name, text).units)
    for (const [id, members] of uses.modules) addUse(all, id, members);
  return all;
}

/** `text`, the file `id`, which asks for modules by calling `requireName`. */
export const outlineOf = (id: string, text: string, requireName = "require"): FileOutline =>
  new Outliner(id, text, requireName);
