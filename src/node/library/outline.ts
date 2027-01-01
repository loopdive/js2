// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The pieces of a file that can be left out by themselves, and what each of them uses: of Node's `lib/`, or a program's. */
import { ts } from "../../ts-api.js";
import {
  hasFallback,
  isAssignment,
  isMemberName,
  isModuleExports,
  isNamedBuiltin,
  ModuleNames,
  PROCESS,
  takenMember,
  takenMembers,
} from "./module-names.js";
import { isModuleStatement, specifierOf } from "./module-statements.js";

/** By a module's id: the members read of it, or `"all"` where it is used as a value. */
export type ModuleUses = Map<string, ReadonlySet<string> | "all">;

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
  /** The members that are the exports themselves: `EventEmitter.EventEmitter = EventEmitter` in `events`. */
  readonly itself: ReadonlySet<string>;
}

/** Calls that only change their first argument, and do nothing where that is not used. */
const FILLS_IN = /^Object(Assign|DefineProperties|DefineProperty|Freeze|SetPrototypeOf)$/;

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

/** The variables that the static blocks of the classes in `node` set: `static { isKeyObject = (key) => #slots in key; }`. */
function setByClasses(node: ts.Node, isInBlock = false): string[] {
  const own = isInBlock && isAssignment(node) && ts.isIdentifier(node.left) ? [node.left.text] : [];
  const isBlock = isInBlock || ts.isClassStaticBlockDeclaration(node);
  ts.forEachChild(node, (child) => void own.push(...setByClasses(child, isBlock)));
  return own;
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

/** The texts of a list of string literals, or undefined for anything else. */
const literalTexts = (list: ts.Expression | undefined): string[] | undefined =>
  list && ts.isArrayLiteralExpression(list) && list.elements.every(ts.isStringLiteralLike)
    ? list.elements.map((element) => (element as ts.StringLiteral).text)
    : undefined;

/** The parts of `whole` beside `part`: the targets of an assignment, the callee of a call. */
function beside(whole: ts.Node, part: ts.Node): ts.Node[] {
  if (whole === part) return [];
  const isAround = whole.pos <= part.pos && part.end <= whole.end;
  return isAround ? whole.getChildren().flatMap((child) => beside(child, part)) : [whole];
}

class Outliner {
  private readonly source: ts.SourceFile;
  private readonly modules: ModuleNames;
  readonly units: Unit[] = [];
  readonly effects: Unit[] = [];
  readonly byName = new Map<string, Unit[]>();
  readonly byWord = new Map<string, Unit[]>();
  readonly exports = new Map<string, Unit[]>();
  readonly itself = new Set<string>();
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
    for (const name of nodes.flatMap((node) => setByClasses(node))) Outliner.file(this.byName, name, unit);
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
      const { name: pattern, initializer: value } = first!;
      const isSeparable = declarations.length === 1 && value !== undefined && !hasFallback(value);
      const isExports = isSeparable && ts.isIdentifier(pattern) && this.modules.moduleOf(pattern) === this.id;
      // `const posix = { … }` behind `module.exports = posix`, `const QueryString = module.exports = { … }`
      if (isExports && this.exportedObject(statement, this.ownValue(value))) return;
      if (isSeparable && ts.isObjectBindingPattern(pattern) && takenMembers(pattern) !== "all")
        this.destructuring(statement, pattern, value);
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
    // What holds the method is used as well: `const { join } = process.getBuiltinModule("path")`.
    const asked = module === undefined ? [value] : isNamedBuiltin(value) ? [value.expression] : [];
    const whole = this.unit(statement, asked);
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
      if (this.exportedObject(statement, this.ownValue(right))) return;
      if (ts.isIdentifier(right)) this.membersThatAre(right.text).forEach((member) => this.itself.add(member));
    }
    if (expression && this.definedExports(statement, expression)) return;
    const unit = this.unit(statement, [statement]);
    const code = expression && this.errorCode(expression);
    const changed = expression && this.changed(expression);
    if (code !== undefined) Outliner.file(this.byWord, code, unit);
    else if (changed) for (const [index, name] of changed) Outliner.file(index, name, unit);
    else this.effects.push(unit);
  }

  /** What the exports are: `{ … }` of `module.exports = fs = { … }`, where `fs` is a name for them. */
  private ownValue(value: ts.Expression): ts.Expression {
    return isAssignment(value) && this.modules.moduleOf(value.left) === this.id ? this.ownValue(value.right) : value;
  }

  /**
   * `ObjectDefineProperties(module.exports, { a: { get } })` and `defineLazyProperties(module.exports, 'x', ['a'])`,
   * which make members of the exports.
   */
  private definedExports(statement: ts.Statement, expression: ts.Expression): boolean {
    if (!ts.isCallExpression(expression)) return false;
    const [target, ...given] = expression.arguments;
    if (!target || this.modules.moduleOf(target) !== this.id) return false;
    const callee = expression.expression.getText();
    if (callee === "ObjectDefineProperties") return this.exportedObject(statement, given[0]!);
    const names = callee === "defineLazyProperties" ? literalTexts(given[1]) : undefined;
    if (names === undefined) return false;
    const unit = this.unit(statement, [statement]);
    for (const name of names) Outliner.file(this.exports, name, unit);
    return true;
  }

  /**
   * The members of `object` in `module.exports = { a, b() {} }`, unless it is no literal or they ask for each other
   * through `this`.
   */
  private exportedObject(statement: ts.Statement, object: ts.Expression): boolean {
    if (!ts.isObjectLiteralExpression(object)) return false;
    const usesThis = (node: ts.Node): boolean =>
      node.kind === ts.SyntaxKind.ThisKeyword || (ts.forEachChild(node, usesThis) ?? false);
    if (object.properties.some(ts.isSpreadAssignment) || usesThis(object)) return false;
    const named = object.properties.filter(({ name }) => name && !ts.isComputedPropertyName(name));
    const whole = this.unit(statement, [
      ...beside(statement, object),
      ...object.properties.filter((property) => !named.includes(property)),
    ]);
    this.effects.push(whole);
    for (const property of named) {
      const name = property.name as ts.Identifier | ts.StringLiteral;
      const unit = this.unit(this.listed(property), [property], whole);
      if (name.text === "__proto__") this.effects.push(unit);
      Outliner.file(this.exports, name.text, unit);
    }
    return true;
  }

  /** The members that the file gives the value `name` and that are `name` itself. */
  private membersThatAre(name: string): string[] {
    const isName = (value: ts.Expression) => ts.isIdentifier(value) && value.text === name;
    return this.source.statements.flatMap((statement) => {
      const value = ts.isExpressionStatement(statement) ? statement.expression : undefined;
      if (!value || !isAssignment(value) || !isName(value.right)) return [];
      return ts.isPropertyAccessExpression(value.left) && isName(value.left.expression) ? [value.left.name.text] : [];
    });
  }

  /** `module.exports.x`, `exports.x` and, where `fs` is a name for the exports, `fs.x`. */
  private exportedMember(target: ts.Expression): string | undefined {
    if (!ts.isPropertyAccessExpression(target)) return undefined;
    return this.modules.moduleOf(target.expression) === this.id ? target.name.text : undefined;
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
      targets.push(...value.arguments.slice(0, 1));
    const changed = targets.map((target) => {
      const member = this.exportedMember(target);
      // For Node's other files, which read it from where the object is made: `Stream._isUint8Array`.
      if (member?.startsWith("_")) return undefined;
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
      if (isModuleStatement(child)) {
        addUse(uses.modules, specifierOf(child), this.modules.imported(child));
        return;
      }
      // The inner name in `const Process = function process() {}` belongs to the function alone.
      const { parent } = child;
      if ((ts.isFunctionExpression(parent) || ts.isClassExpression(parent)) && parent.name === child) return;
      const module = ts.isExpression(child) ? this.modules.moduleOf(child) : undefined;
      if (module !== undefined && !isAssignment(child))
        addUse(uses.modules, module, this.modules.taken(child as ts.Expression, module));
      const ofProcess = ts.isBindingElement(child) ? this.modules.takenOfProcess(child) : undefined;
      if (ofProcess !== undefined) addUse(uses.modules, PROCESS, ofProcess);
      // A function of the exports that calls another: `return this.b()`.
      if (ts.isPropertyAccessExpression(child) && child.expression.kind === ts.SyntaxKind.ThisKeyword)
        addUse(uses.modules, this.id, new Set([child.name.text]));
      const loaded = this.modules.passedLoader(child);
      if (loaded !== undefined) addUse(uses.modules, loaded, "all");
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

  /** `defineLazyProperties(module.exports, '<id>', ['<member>'])`. */
  private lazyExports(node: ts.Node, uses: Uses): void {
    if (!ts.isCallExpression(node) || node.expression.getText() !== "defineLazyProperties") return;
    const [, id, members] = node.arguments;
    if (id && ts.isStringLiteralLike(id)) {
      const names = literalTexts(members);
      addUse(uses.modules, id.text, names ? new Set(names) : "all");
    }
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
