// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8815) What a CommonJS file does with the names Node's module wrapper gives it: `require`, `module`, `exports`,
// `__filename`, `__dirname` and the wrapper's own `arguments`. A name means the wrapper's parameter where no scope
// below the file binds it. A `var` of the file is the parameter itself, as in Node; a function declaration replaces it.

import {
  argumentsObjectOwner,
  bindsBelow,
  isInitializedAt,
  lexicalVariableDeclarationOf,
  resolvesToSourceBinding,
} from "../../ir/analysis/ast-scope.js";
import { moduleAliasAccess, type ModuleAliasAccess } from "../ir/cjs-closed-module-alias.js";
import { identifierWritesOf, isNonReferenceName, isTypePosition } from "../../shared/binding-writes.js";
import { constantStringValue } from "../../shared/literal-string-value.js";
import { ts } from "../../ts-api.js";

type WrapperName = "require" | "module" | "exports" | "__filename" | "__dirname" | "arguments";

const WRAPPER_NAMES: ReadonlySet<string> = new Set<WrapperName>([
  "require",
  "module",
  "exports",
  "__filename",
  "__dirname",
  "arguments",
]);

/** Members of Node's `module` that the loaders do not provide. */
const MODULE_MEMBERS = new Set(["children", "filename", "id", "isPreloading", "loaded", "parent", "path", "paths"]);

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
  readonly computed: readonly ts.CallExpression[];
  /** `require` is a value or is called with a computed name, so it can be called with any name. */
  readonly passesRequire: boolean;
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

export function isAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

export function pathsAccess(access: ts.Node) {
  const member = access.parent;
  if (isAccess(member) && member.expression === access && memberName(member) === "paths" && !ts.isOptionalChain(member))
    return member;
}

/** A direct paths call reads resolve without escaping or replacing it. */
export function searchAccess({ what, node, isCallee }: UnsupportedUse) {
  if (what !== "require.resolve") return;
  if (isCallee) return ts.isCallExpression(node.parent) && node.parent.arguments.length === 2 ? node : undefined;
  const member = pathsAccess(node.parent);
  if (member && isComputedCall(member)) return node.parent;
}

/** Whether `node` is the wrapper's `name`, or the file's own `var` for it. */
export function isWrapperName(node: ts.Node, name: WrapperName, source: ts.SourceFile): node is ts.Identifier {
  if (!ts.isIdentifier(node) || node.text !== name || isNonReferenceName(node)) return false;
  // A destructuring key selects a property. A computed key still reads its expression.
  if (ts.isBindingElement(node.parent) && node.parent.propertyName === node) return false;
  return name === "arguments" ? argumentsObjectOwner(node) === undefined : !bindsBelow(node, source);
}

const literalArgument = (call: ts.CallExpression | ts.NewExpression): string | undefined => {
  const first = call.arguments?.[0];
  return first && ts.isStringLiteralLike(first) ? first.text : undefined;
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
  if (!ts.isCallExpression(call) || call.expression !== callee || !call.arguments.length) return;
  const specifier =
    literalArgument(call) ??
    constantStringValue(call.arguments[0]!, (use) => {
      if (!ts.isIdentifier(use)) return;
      const binding = lexicalVariableDeclarationOf(use);
      if (!binding?.initializer || (binding.parent.flags & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return;
      if (!isInitializedAt(binding, use) || ts.findAncestor(use, ts.isWithStatement)) return;
      return constantStringValue(binding.initializer);
    });
  return specifier === undefined ? undefined : { specifier, call };
}

/** A direct call whose first argument still needs a runtime dispatch. */
export function isComputedCall(use: ts.Expression): use is ts.Expression & { parent: ts.CallExpression } {
  const parent = use.parent;
  return (
    ts.isCallExpression(parent) &&
    parent.expression === use &&
    !ts.isOptionalChain(parent) &&
    !!parent.arguments.length &&
    !ts.isSpreadElement(parent.arguments[0]!)
  );
}

/** The use of a member of `require` or `module` that the loaders do not provide. */
export function memberUse(object: ts.Identifier, what: string): UnsupportedUse {
  const { parent } = object;
  const isCallee = ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
  return { node: isCallee ? (parent as ts.Expression) : object, isCallee, what };
}

/** `a === b`, `a == b` and their negations. */
export const isEqualityTest = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && /^[!=]==?$/.test(node.operatorToken.getText());

class WrapperNamesReader implements WrapperNames {
  readonly requires: RequireCall[] = [];
  readonly computed: ts.CallExpression[] = [];
  readonly passedSpecifiers = new Set<string>();
  readonly unsupported: UnsupportedUse[] = [];
  readonly replaced = new Set<string>();
  readonly declared = new Set<string>();
  readonly mainReads: ts.Expression[] = [];
  readsProcess = false;
  passesRequire = false;
  readonly moduleAlias: ModuleAliasAccess = "open";
  keepsRequire = false;
  readsModuleRequire = false;
  /** The file's own functions with these names: no use of them is one of the wrapper's. */
  private readonly functions = new Set<string>();
  private passesModule = false;
  private readsRequireMember = false;

  constructor(private readonly source: ts.SourceFile) {
    this.readBindings(source);
    for (const name of this.functions) this.replaced.add(name);
    this.readUses(source);
    if (this.passesModule && this.readsRequireMember) {
      if (
        !this.passesRequire &&
        !this.replaced.has("module") &&
        !this.declared.has("require") &&
        !this.unsupported.length
      )
        this.moduleAlias = moduleAliasAccess(source, this.passedSpecifiers);
      this.readsModuleRequire = this.keepsRequire = this.passesRequire = true;
    }
  }

  /** The file's bindings first: what a name means does not depend on the order of the text. */
  private readBindings(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) && node.parent === this.source && node.name)
      if (WRAPPER_NAMES.has(node.name.text)) this.functions.add(node.name.text);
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
    if (this.functions.has(name.text)) return;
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
    this.passesModule ||= isReplaced || (member === undefined && !isEqualityTest(name.parent));
    if (!isReplaced && member !== undefined && MODULE_MEMBERS.has(member))
      this.unsupported.push(memberUse(name, `module.${member}`));
  }

  private readRequire(name: ts.Identifier, member: string | undefined): void {
    // The file's `var require` starts as the wrapper's and may be anything later.
    if (this.replaced.has("require")) {
      const { parent } = name;
      const isStore = ts.isBinaryExpression(parent) && parent.left === name;
      if (!isStore) this.keepsRequire = this.passesRequire = true;
    } else if (this.linkCall(name)) return;
    else if (member === "main") this.mainReads.push(name.parent as ts.Expression);
    else if (member !== undefined && (name.parent as ts.AccessExpression).expression === name)
      this.unsupported.push(memberUse(name, `require.${member}`));
    else {
      this.keepsRequire = true;
      this.passesRequire ||= !ts.isTypeOfExpression(name.parent) && !isEqualityTest(name.parent);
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
    else if (isDirect && isComputedCall(callee)) this.computed.push(callee.parent);
    return call !== undefined;
  }
}

const read = new WeakMap<ts.SourceFile, WrapperNames>();

export function wrapperNames(source: ts.SourceFile): WrapperNames {
  let names = read.get(source);
  if (!names) read.set(source, (names = new WrapperNamesReader(source)));
  return names;
}

/** Cheap filter before tracking calls through other modules' bindings. */
export function mayExportRequire(source: ts.SourceFile): boolean {
  return /require|\\u/.test(source.text) && /exports|\\u/.test(source.text) && wrapperNames(source).passesRequire;
}
