// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9854) `enum` and `namespace` as JavaScript. Both are an object that a function fills:
 * `var N; (function (N) { … })(N || (N = {}));`. A further declaration of the name fills the same object.
 */
import { isErased, isTypeOnly } from "../../shared/type-only-syntax.js";
import { isBindingSiteName } from "../../shared/binding-writes.js";
import { isValueReference } from "../../shared/intrinsic-prototype-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { type EnumValues, enumValues, memberName } from "./enum-values.js";
import type { Meaning } from "./meanings.js";
import type { TextEdits } from "./text-edits.js";

type Holder = ts.EnumDeclaration | ts.ModuleDeclaration;

const isHolder = (node: ts.Node): node is Holder => ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node);

export const isExported = (node: ts.Declaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;

const isNameOfHolder = (name: ts.Identifier): boolean => isHolder(name.parent) && name.parent.name === name;

const isConstEnum = (node: ts.Node): boolean =>
  ts.isEnumDeclaration(node) && (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Const) !== 0;

/** Whether nothing of the holder is left at run time: a namespace of types, or a `const enum`, whose uses are values. */
export function isEmptyHolder(node: ts.Node): boolean {
  if (isConstEnum(node)) return true;
  if (!ts.isModuleDeclaration(node)) return false;
  if (!node.body || ts.isStringLiteral(node.name)) return true;
  if (!ts.isModuleBlock(node.body)) return isEmptyHolder(node.body);
  // As for TypeScript, a name with `declare` is something: other code provides it.
  const isNothing = (statement: ts.Statement): boolean =>
    isTypeOnly(statement) ||
    isEmptyHolder(statement) ||
    (ts.isImportEqualsDeclaration(statement) && !isExported(statement as ts.ImportEqualsDeclaration));
  return node.body.statements.every(isNothing);
}

/** The holder whose object has the declaration as a member. */
function holderOf(declaration: ts.Declaration): Holder | undefined {
  if (ts.isEnumMember(declaration)) return declaration.parent;
  if (!isExported(declaration)) return undefined;
  // The B of `namespace A.B` is a member of A.
  if (ts.isModuleDeclaration(declaration.parent)) return declaration.parent;
  const block = ts.findAncestor(declaration.parent, (node) => ts.isModuleBlock(node) || ts.isFunctionLike(node));
  return block && ts.isModuleBlock(block) ? block.parent : undefined;
}

export class Holders {
  private readonly values: EnumValues;
  private readonly parameters = new Map<Holder, string>();

  constructor(
    private readonly edits: TextEdits,
    private readonly checker: ts.TypeChecker,
    private readonly meaningOf: Meaning,
  ) {
    this.values = enumValues(meaningOf);
  }

  /** What the function that fills `holder` calls the object: its name, unless the body declares that name again. */
  private parameterOf(holder: Holder): string {
    const known = this.parameters.get(holder);
    if (known) return known;
    const name = holder.name.text;
    const declares = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) && node.text === name && (isBindingSiteName(node) || isNameOfHolder(node))) ||
      forEachChild(node, declares) === true;
    const isTaken = (parameter: string): boolean =>
      this.edits.text.includes(parameter) || [...this.parameters.values()].includes(parameter);
    let parameter = name;
    if (ts.isModuleDeclaration(holder) && declares(holder.body!))
      for (let index = 1; parameter === name || isTaken(parameter); index++) parameter = `${name}_${index}`;
    this.parameters.set(holder, parameter);
    return parameter;
  }

  /** The object that has the variable, function, class or holder `member` as a member, seen from `place`. */
  private ownerAt(place: ts.Node, member: ts.Symbol, declaration: ts.Declaration): string | undefined {
    const holder = holderOf(declaration);
    const symbol = holder && this.symbolOf(holder);
    const around = symbol && ts.findAncestor(place, (node) => isHolder(node) && this.symbolOf(node) === symbol);
    if (!around) return undefined;
    // A function, a class or a holder is also a variable of the body that declares it.
    const isOfBody = (each: ts.Declaration): boolean =>
      (ts.isClassLike(each) || ts.isFunctionLike(each) || isHolder(each)) && holderOf(each) === around;
    const isVariable = member.declarations?.some(isOfBody);
    return isVariable ? undefined : this.parameterOf(around as Holder);
  }

  private symbolOf(holder: Holder): ts.Symbol | undefined {
    return this.checker.getSymbolAtLocation(holder.name);
  }

  /** `N.` for a name that means a member of the holder around it. */
  private qualifier(name: ts.Identifier): string {
    const { parent } = name;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? this.checker.getShorthandAssignmentValueSymbol(parent)
      : this.checker.getSymbolAtLocation(name);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.find(ts.isImportEqualsDeclaration);
    const owner = symbol && declaration && this.ownerAt(name, symbol, declaration);
    return owner === undefined ? "" : `${owner}.`;
  }

  /** Edits a name that reads or writes a variable. */
  reference(name: ts.Identifier): void {
    if (isValueReference(name)) this.qualify(name, ts.isShorthandPropertyAssignment(name.parent));
  }

  private qualify(name: ts.Identifier, isShorthand: boolean): void {
    const qualifier = this.qualifier(name);
    if (qualifier) this.edits.insert(this.edits.startOf(name), isShorthand ? `${name.text}: ${qualifier}` : qualifier);
  }

  /** Puts the value of a member of a `const enum` in its place. */
  constantMember(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean {
    const owner = this.meaningOf(access.expression);
    if (!owner || (owner.flags & ts.SymbolFlags.ConstEnum) === 0) return false;
    const member = this.meaningOf(access)?.valueDeclaration;
    const value = member && ts.isEnumMember(member) ? this.values.valueOfMember(member) : undefined;
    if (value === undefined) return false;
    this.edits.replace(this.edits.startOf(access), access.end, `(${valueText(value)})`);
    return true;
  }

  /** The start and the end of the function that fills `holder`, whose text begins at `start`. */
  open(holder: Holder, start: number): void {
    const { edits } = this;
    const { name } = holder;
    const owner = holderOf(holder);
    const scope = ts.isSourceFile(holder.parent) ? "var" : "let";
    const declares = isDeclaredBefore(holder)
      ? ""
      : `${ts.isSourceFile(holder.parent) && isExported(holder) ? "export " : ""}${scope} ${name.text}; `;
    const body = ts.isEnumDeclaration(holder) ? holder.members.pos : innerStart(holder.body!);
    edits.replace(start, body, `${declares}(function (${this.parameterOf(holder)}) {`);
    const member = owner && `${this.parameterOf(owner)}.${name.text}`;
    const target = member ? `${name.text} = ${member} || (${member} = {})` : `${name.text} || (${name.text} = {})`;
    const isDotted = ts.isModuleDeclaration(holder) && !ts.isModuleBlock(holder.body!);
    edits.replace(isDotted ? holder.end : holder.end - 1, holder.end, `})(${target});`);
  }

  /** Edits the members of an `enum`; `visit` takes the values that only the run tells. */
  members(node: ts.EnumDeclaration, visit: (value: ts.Expression) => void): void {
    const { edits } = this;
    const object = this.parameterOf(node);
    node.members.forEach((member, index) => {
      const start = edits.startOf(member);
      const after = node.members[index + 1];
      const end = after ? edits.startOf(after) : node.end - 1;
      const name = JSON.stringify(memberName(member));
      const value = this.values.valueOfMember(member);
      const isText = typeof value === "string" || this.values.isText(member);
      const [open, close] = isText
        ? [`${object}[${name}] = `, "; "]
        : [`${object}[${object}[${name}] = `, `] = ${name}; `];
      const { initializer } = member;
      if (value !== undefined || !initializer) {
        edits.replace(start, end, `${open}${value === undefined ? "undefined" : valueText(value)}${close}`);
        return;
      }
      edits.replace(start, edits.startOf(initializer), open);
      visit(initializer);
      edits.replace(initializer.end, end, close);
    });
  }

  /** `export const a = 1, { b } = x;` in a namespace stores into its object: `N.a = 1, ({ b: N.b } = x);`. */
  exportedVariables(statement: ts.VariableStatement): void {
    const { edits } = this;
    const all = statement.declarationList.declarations;
    const stores = all.filter(({ initializer }) => initializer);
    const [first] = stores;
    if (!first) {
      edits.remove(edits.startOf(statement), statement.end);
      return;
    }
    let from = edits.startOf(statement);
    for (const store of stores) {
      const isPattern = !ts.isIdentifier(store.name);
      const start = edits.startOf(store);
      edits.replace(from, start, `${store === first ? "" : ", "}${isPattern ? "(" : ""}`);
      this.storeTarget(store.name);
      if (isPattern) edits.insert(store.end, ")");
      from = store.end;
    }
    if (from < all.end) edits.replace(from, all.end, "");
  }

  private storeTarget(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) {
      const { parent } = name;
      const isShorthand =
        ts.isBindingElement(parent) &&
        ts.isObjectBindingPattern(parent.parent) &&
        !parent.propertyName &&
        !parent.dotDotDotToken;
      this.qualify(name, isShorthand);
      return;
    }
    for (const element of name.elements) if (ts.isBindingElement(element)) this.storeTarget(element.name);
  }

  /** `export function f() {}` in a namespace is a variable and a member. */
  exportedDeclaration(node: ts.FunctionDeclaration | ts.ClassDeclaration): void {
    const owner = holderOf(node);
    if (!owner || !node.name) return;
    this.edits.insert(node.end, ` ${this.parameterOf(owner)}.${node.name.text} = ${node.name.text};`);
  }

  /** `import a = N.b;` */
  importedName(node: ts.ImportEqualsDeclaration): void {
    const { edits } = this;
    const reference = node.moduleReference as ts.EntityName;
    const owner = holderOf(node);
    const isGlobal = ts.isSourceFile(node.parent);
    const target = owner
      ? `${this.parameterOf(owner)}.${node.name.text}`
      : `${isGlobal && isExported(node) ? "export " : ""}var ${node.name.text}`;
    edits.replace(edits.startOf(node), edits.startOf(reference), `${target} = `);
    let first = reference;
    while (ts.isQualifiedName(first)) first = first.left;
    this.qualify(first, false);
  }
}

const innerStart = (body: ts.ModuleBody | ts.JSDocNamespaceDeclaration): number =>
  ts.isModuleBlock(body) ? body.statements.pos : body.getStart();

/** Whether an earlier statement of the same scope declares the variable of `holder`. */
function isDeclaredBefore(holder: Holder): boolean {
  const { statements = [] } = holder.parent as Partial<ts.BlockLike>;
  for (const statement of statements) {
    if (statement === holder) return false;
    if (isErased(statement) || (ts.isModuleDeclaration(statement) && isEmptyHolder(statement))) continue;
    const isVariable = isHolder(statement) || ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement);
    if (isVariable && statement.name?.text === holder.name.text) return true;
  }
  return false;
}

/** The source of a constant. */
const valueText = (value: number | string): string =>
  typeof value === "string" ? JSON.stringify(value) : String(value);
