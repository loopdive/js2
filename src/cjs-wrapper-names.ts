// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) What a CommonJS file does with the names Node's module wrapper gives it: `require`, `module`, `exports`,
// `__filename`, `__dirname` and the wrapper's own `arguments`. A name means the wrapper's parameter where no scope
// below the file binds it. A `var` of the file is the parameter itself, as in Node; a function declaration replaces it.

import { withBlanks } from "./deadcode-elide.js";
import { argumentsObjectOwner, bindsBelow, resolvesToSourceBinding } from "./ir/analysis/ast-scope.js";
import { moduleAliasAccess, type ModuleAliasAccess } from "./ir/modules/cjs-closed-module-alias.js";
import { isAmbientDeclaration } from "./shared/ambient-declarations.js";
import { identifierWritesOf, isNonReferenceName, isTypePosition } from "./shared/binding-writes.js";
import { constantStringValue } from "./shared/literal-string-value.js";
import { nodesOf } from "./shared/syntax-nodes.js";
import { ts } from "./ts-api.js";

type WrapperName = "require" | "module" | "exports" | "__filename" | "__dirname" | "arguments";

const WRAPPER_NAMES: ReadonlySet<string> = new Set<WrapperName>([
  "require",
  "module",
  "exports",
  "__filename",
  "__dirname",
  "arguments",
]);

const isNameOfWrapper = (name: string): name is WrapperName => WRAPPER_NAMES.has(name);

/** Members of Node's `module` that the loaders do not provide. */
export const MODULE_MEMBERS: ReadonlySet<string> = new Set([
  "children",
  "filename",
  "id",
  "isPreloading",
  "loaded",
  "parent",
  "path",
  "paths",
]);

export interface RequireCall {
  readonly specifier: string;
  readonly call: ts.CallExpression;
}

/** An expression that needs more of Node's module system than the loaders have. */
export interface UnsupportedUse {
  /** The callee of a call, or the first part of any other use: with an abort there, the rest is never evaluated. */
  readonly node: ts.Expression;
  readonly isCallee: boolean;
  readonly what: string;
}

export interface WrapperNames {
  /** `require("x")` and `module.require("x")` on the wrapper's names: calls of a known module. */
  readonly requires: readonly RequireCall[];
  /** `require` is a value or is called with a computed name, so it can be called with any name. */
  readonly passesRequire: boolean;
  /** `require` is a value, so other code can change its members. */
  readonly holdsRequire: boolean;
  /** A guarded alias needs the loader, but all its calls have known names. */
  readonly moduleAlias: ModuleAliasAccess;
  /**
   * With `passesRequire`: the names in calls that may be calls of that value. (#9094) An absolute one is a file of the
   * machine, which such a call reads or runs (`readFileSync("/usr/bin/ldd")`): no module of the program.
   */
  readonly passedSpecifiers: ReadonlySet<string>;
  /** `require` is left in the text, if only in `typeof require`. */
  readonly keepsRequire: boolean;
  /** `module.require` is reached through a value, so the module object needs the member. */
  readonly readsModuleRequire: boolean;
  readonly unsupported: readonly UnsupportedUse[];
  /** The wrapper's names the file binds again, `var` declarations without a value aside. */
  readonly replaced: ReadonlySet<string>;
  /** The wrapper's names the file declares, `var`s included. */
  readonly declared: ReadonlySet<string>;
  /** The file reads the global `process`. */
  readonly readsProcess: boolean;
  /** `require.main`. */
  readonly mainReads: readonly ts.Expression[];
  /** For `read` in `read === module`, with the wrapper's `module`: true, in `read !== module` false. */
  readonly comparesModule: (read: ts.Expression) => boolean | undefined;
}

/** The name of `object.name` and `object["name"]`. */
export function memberName(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (!ts.isElementAccessExpression(node)) return undefined;
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
}

/** Whether `node` is the function that a call names. */
export const isCalled = (node: ts.Node): boolean => ts.isCallExpression(node.parent) && node.parent.expression === node;

/** The key in `const { exports: own } = object`. */
const isBindingKey = (name: ts.Identifier): boolean =>
  ts.isBindingElement(name.parent) && name.parent.propertyName === name;

/** Whether `node` is the wrapper's `name`, or the file's own `var` for it, where the program has its value. */
export function isWrapperName(node: ts.Node, name: WrapperName, source: ts.SourceFile): node is ts.Identifier {
  if (!ts.isIdentifier(node) || node.text !== name || isNonReferenceName(node)) return false;
  if (isBindingKey(node) || isTypePosition(node)) return false;
  return name === "arguments" ? argumentsObjectOwner(node) === undefined : !bindsBelow(node, source);
}

/** Whether the file uses a name of the wrapper without declaring it, which only CommonJS has. */
export const needsWrapper = (source: ts.SourceFile): boolean =>
  nodesOf(source, ts.isIdentifier).some(
    (name) => isNameOfWrapper(name.text) && isWrapperName(name, name.text, source) && !resolvesToSourceBinding(name),
  );

/** Whether `statement` only tells TypeScript of names of the wrapper: `declare const module: { exports: any }`. */
function declaresWrapper(statement: ts.Statement): boolean {
  if (!isAmbientDeclaration(statement)) return false;
  if (ts.isFunctionDeclaration(statement)) return !!statement.name && isNameOfWrapper(statement.name.text);
  return (
    ts.isVariableStatement(statement) &&
    statement.declarationList.declarations.every(({ name }) => ts.isIdentifier(name) && isNameOfWrapper(name.text))
  );
}

/** The file's text without the {@link declaresWrapper} statements, which bind nothing when it runs. */
export const withoutWrapperDeclarations = (source: ts.SourceFile): string =>
  withBlanks(
    source.text,
    source.statements
      .filter(declaresWrapper)
      .map((node) => ({ start: node.getStart(source), end: node.end, text: "" })),
  );

const literalArgument = (call: ts.CallExpression | ts.NewExpression): string | undefined => {
  const first = call.arguments?.[0];
  return first && constantStringValue(first);
};

/**
 * (#9094) Whether `specifier` is the absolute name of a file that is not a module's by its extension. A call beside a
 * computed `require` that holds it (`readFileSync("/usr/bin/ldd")`) reads the file, it does not name a module.
 */
const isMachineFile = (specifier: string): boolean =>
  /^(?:[\\/]|[A-Za-z]:[\\/])/.test(specifier) && !/\.(?:[cm]?js|json)$/.test(specifier);

/** The name in a call that may be one of a `require` held as a value. */
export function passedSpecifier(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return undefined;
  if (!ts.isIdentifier(node.expression) && memberName(node.expression) !== "require") return undefined;
  const specifier = literalArgument(node);
  return specifier === undefined || isMachineFile(specifier) ? undefined : specifier;
}

/** The call of `callee`, a `require`, by the name of a module. */
export function requireCall(callee: ts.Expression): RequireCall | undefined {
  const call = callee.parent;
  const specifier = isCalled(callee) ? literalArgument(call as ts.CallExpression) : undefined;
  return specifier === undefined ? undefined : { specifier, call: call as ts.CallExpression };
}

/** The use of a member of `require` or `module` that the loaders do not provide. */
export function memberUse(object: ts.Expression, what: string): UnsupportedUse {
  const { parent } = object;
  const isCallee = isCalled(parent);
  return { node: isCallee ? (parent as ts.Expression) : object, isCallee, what };
}

/** `a === b`, `a == b` and their negations. */
export const isEqualityTest = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText());

/** The name of a function or an import that the file itself declares. */
function ownValueName(node: ts.Node, source: ts.SourceFile): string | undefined {
  const isImport = ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node);
  return isImport || (ts.isFunctionDeclaration(node) && node.parent === source) ? node.name?.text : undefined;
}

class WrapperNamesReader implements WrapperNames {
  readonly requires: RequireCall[] = [];
  readonly passedSpecifiers = new Set<string>();
  readonly unsupported: UnsupportedUse[] = [];
  readonly replaced = new Set<string>();
  readonly declared = new Set<string>();
  readonly mainReads: ts.Expression[] = [];
  readsProcess = false;
  passesRequire = false;
  holdsRequire = false;
  readonly moduleAlias: ModuleAliasAccess = "open";
  keepsRequire = false;
  readsModuleRequire = false;
  /** The file's own functions and imports with these names: no use of them is one of the wrapper's. */
  private readonly ownValues = new Set<string>();
  private passesModule = false;
  private readsRequireMember = false;

  constructor(private readonly source: ts.SourceFile) {
    this.readBindings(source);
    for (const name of this.ownValues) this.replaced.add(name);
    this.readUses(source);
    if (this.passesModule && this.readsRequireMember) {
      if (
        !this.passesRequire &&
        !this.replaced.has("module") &&
        !this.declared.has("require") &&
        !this.unsupported.length
      )
        this.moduleAlias = moduleAliasAccess(source, this.passedSpecifiers);
      this.readsModuleRequire = this.keepsRequire = this.passesRequire = this.holdsRequire = true;
    }
  }

  /** The file's bindings first: what a name means does not depend on the order of the text. */
  private readBindings(node: ts.Node): void {
    const own = ownValueName(node, this.source);
    if (own !== undefined && WRAPPER_NAMES.has(own)) this.ownValues.add(own);
    for (const { target } of identifierWritesOf(node))
      if (WRAPPER_NAMES.has(target.text) && !bindsBelow(target, this.source)) this.replaced.add(target.text);
    if (ts.isIdentifier(node) && WRAPPER_NAMES.has(node.text) && !bindsBelow(node, this.source))
      if (resolvesToSourceBinding(node)) this.declared.add(node.text);
    ts.forEachChild(node, (child) => this.readBindings(child));
  }

  private is(node: ts.Node, name: WrapperName): boolean {
    return !this.replaced.has(name) && isWrapperName(node, name, this.source);
  }

  readonly comparesModule = ({ parent }: ts.Expression): boolean | undefined => {
    if (!isEqualityTest(parent)) return undefined;
    if (!this.is(parent.left, "module") && !this.is(parent.right, "module")) return undefined;
    return !parent.operatorToken.getText().startsWith("!");
  };

  private readUses(node: ts.Node): void {
    if (ts.isIdentifier(node)) this.readName(node);
    else if (memberName(node) === "require") this.readRequireMember(node as ts.AccessExpression);
    const passed = passedSpecifier(node);
    if (passed !== undefined) this.passedSpecifiers.add(passed);
    ts.forEachChild(node, (child) => this.readUses(child));
  }

  private readName(name: ts.Identifier): void {
    if (name.text === "process")
      this.readsProcess ||= !isNonReferenceName(name) && !isTypePosition(name) && !resolvesToSourceBinding(name);
    if (this.ownValues.has(name.text)) return;
    const { text } = name;
    const member = memberName(name.parent);
    if (isWrapperName(name, "require", this.source)) this.readRequire(name, member);
    else if (isWrapperName(name, "module", this.source)) this.readModule(name, member);
    else if (this.is(name, "__filename") || this.is(name, "__dirname") || this.is(name, "arguments"))
      this.unsupported.push({
        node: name,
        isCallee: false,
        what: text === "arguments" ? "arguments of the module" : text,
      });
  }

  private readModule(name: ts.Identifier, member: string | undefined): void {
    const isReplaced = this.replaced.has("module");
    this.passesModule ||= isReplaced || member === undefined;
    if (!isReplaced && member !== undefined && MODULE_MEMBERS.has(member))
      this.unsupported.push(memberUse(name, `module.${member}`));
  }

  private readRequire(name: ts.Identifier, member: string | undefined): void {
    // The file's `var require` starts as the wrapper's and may be anything later.
    if (this.replaced.has("require")) {
      const { parent } = name;
      const isStore = ts.isBinaryExpression(parent) && parent.left === name;
      if (!isStore) this.keepsRequire = this.passesRequire = this.holdsRequire = true;
    } else if (this.linkCall(name)) return;
    else if (member === "main") this.mainReads.push(name.parent as ts.Expression);
    else if (member !== undefined && (name.parent as ts.AccessExpression).expression === name)
      this.unsupported.push(memberUse(name, `require.${member}`));
    else {
      this.keepsRequire = true;
      this.passesRequire ||= !ts.isTypeOfExpression(name.parent);
      this.holdsRequire ||= !ts.isTypeOfExpression(name.parent) && !isCalled(name);
    }
  }

  private readRequireMember(access: ts.AccessExpression): void {
    if (!this.is(access.expression, "module")) this.readsRequireMember = true;
    // `module.require` as a value, or called with a computed name.
    else if (!this.linkCall(access)) this.passesModule = this.readsRequireMember = true;
  }

  /** Whether `callee` is called with the name of a module, which makes the call one of {@link requires}. */
  private linkCall(callee: ts.Expression): boolean {
    const isDirect = ts.isIdentifier(callee) || !this.declared.has("require");
    const call = isDirect ? requireCall(callee) : undefined;
    if (call) this.requires.push(call);
    return call !== undefined;
  }
}

const read = new WeakMap<ts.SourceFile, WrapperNames>();

export function wrapperNames(source: ts.SourceFile): WrapperNames {
  let names = read.get(source);
  if (!names) read.set(source, (names = new WrapperNamesReader(source)));
  return names;
}
