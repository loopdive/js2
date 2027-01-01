// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8990) `import.meta` (§13.3.12.1): a module's one ordinary object without a prototype. The module-init makes it before
 * the module's first statement and keeps it in the module's `*import.meta*` home. Node WASI commands and private filesystems supply guest paths. Otherwise there is no
 * file or URL of its own (HostGetImportMetaProperties adds nothing), so code that asks it for a member Node defines is
 * refused where it stands (#9384): a function that is never called does not cost the program.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { boxedBoolean } from "../objects/boxed-constants.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { forEachChild, ts } from "../../ts-api.js";
import { importMetaURL, isImportMeta } from "../../shared/new-target-reads.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";
import type { ModuleBindingGlobal } from "../ast-lowering-plans.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { IrUnsupportedError } from "../outcomes.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";

/** The statics that read the member of their first argument that their second names. */
const NAMED_READS: ReadonlySet<string> = new Set([
  "Object.getOwnPropertyDescriptor",
  "Object.hasOwn",
  "Reflect.get",
  "Reflect.getOwnPropertyDescriptor",
  "Reflect.has",
]);

/** The statics that read every member of an argument. */
const LISTING_READS: ReadonlySet<string> = new Set([
  "JSON.stringify",
  "Object.assign",
  "Object.entries",
  "Object.getOwnPropertyDescriptors",
  "Object.getOwnPropertyNames",
  "Object.keys",
  "Object.values",
  "Reflect.ownKeys",
]);

const HOST_MEMBERS: ReadonlySet<string> = new Set(["url", "dirname", "filename", "resolve", "main"]);

/** What declares the home of `module`'s object: the first `import.meta` in its text, if there is one. */
export function importMetaDeclaration(module: ts.SourceFile): ts.MetaProperty | undefined {
  if (!module.text.includes("meta")) return undefined;
  const find = (node: ts.Node): ts.MetaProperty | undefined => (isImportMeta(node) ? node : forEachChild(node, find));
  return find(module);
}

/** A member that `import.meta` is asked for in the text: a static key, or none where only the run time knows it. */
type AskedKey = string | undefined;

/**
 * What of `meta` its code asks for that Node's host may define, as a member access spells it: `.url`, or `[computed]`. A
 * member access, a pattern, `in`, a spread, a `for-in` head and the statics below count. A value that may be
 * the object (`const meta = import.meta`, an argument of the program's own function, `import.meta ?? {}`) is not followed.
 */
function hostImportMetaMember(meta: ts.MetaProperty, home?: ImportMetaHome): string | undefined {
  const asked = askedKeys(outermostTransparent(meta)).filter(
    (key) =>
      key === undefined ||
      (HOST_MEMBERS.has(key) &&
        !(home?.filename && FILE_MEMBERS.has(key)) &&
        !(key === "main" && home?.main !== undefined)),
  );

  return asked.length === 0 ? undefined : asked[0] === undefined ? "[computed]" : `.${asked[0]}`;
}

function askedKeys(meta: ts.Expression): readonly AskedKey[] {
  const { parent } = meta;
  if (ts.isPropertyAccessExpression(parent)) return [parent.name.text];
  if (ts.isElementAccessExpression(parent) && parent.expression === meta) return [staticKey(parent.argumentExpression)];
  if (ts.isBinaryExpression(parent) && parent.right === meta) {
    if (parent.operatorToken.kind === ts.SyntaxKind.InKeyword) return [staticKey(parent.left)];
    const assigns = parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
    return assigns && ts.isObjectLiteralExpression(parent.left) ? parent.left.properties.map(patternKey) : [];
  }
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent))
    return parent.initializer === meta && ts.isObjectBindingPattern(parent.name)
      ? parent.name.elements.map(patternKey)
      : [];
  if (ts.isCallExpression(parent)) return keysOfCall(parent, meta);
  return ts.isSpreadAssignment(parent) || (ts.isForInStatement(parent) && parent.expression === meta)
    ? [undefined]
    : [];
}

/** The members of its argument `meta` that a call reads itself, if it is a call of one of the statics above. */
function keysOfCall(
  { expression: callee, arguments: args }: ts.CallExpression,
  meta: ts.Expression,
): readonly AskedKey[] {
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return [];
  const name = `${callee.expression.text}.${callee.name.text}`;
  if (LISTING_READS.has(name)) return [undefined];
  return NAMED_READS.has(name) && args[0] === meta && args[1] ? [staticKey(args[1])] : [];
}

/** The key an element of a destructuring pattern reads: none known for a rest element, which reads all. */
function patternKey(element: ts.BindingElement | ts.ObjectLiteralElementLike): AskedKey {
  if (ts.isSpreadAssignment(element) || (ts.isBindingElement(element) && element.dotDotDotToken)) return undefined;
  const name = (ts.isBindingElement(element) && element.propertyName) || element.name!;
  return ts.isIdentifier(name) ? name.text : staticKey(ts.isComputedPropertyName(name) ? name.expression : name);
}

const staticKey = (key: ts.Node): AskedKey =>
  ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;

const FILE_MEMBERS = new Set(["url", "filename", "dirname"]);

export interface ImportMetaHome extends ModuleBindingGlobal {
  readonly filename?: string;
  readonly main?: boolean;
  readonly evalModule?: boolean;
}

/** Make the module's object and store it in `home`. */
export function emitImportMeta(builder: IrFunctionBuilder, home: ImportMetaHome): void {
  const object = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], irVal({ kind: "externref" }))!;
  if (home.filename) {
    const filename = home.filename;
    const dirname = filename.slice(0, filename.lastIndexOf("/")) || "/";
    const url = importMetaURL(filename, home.evalModule);
    const string = (text: string) => builder.emitCoerceToExternref(builder.emitStringConst(text));
    const define = (key: string, value: IrValueId) =>
      emitDefineDataProperty(builder, object, string(key), value, FULL_DATA_DESCRIPTOR);
    define("dirname", string(dirname));
    define("filename", string(filename));
    if (home.main !== undefined) define("main", builder.emitCoerceToExternref(boxedBoolean(builder, home.main)));
    define("url", string(url));
  }
  builder.emitGlobalSet(home.globalRef, builder.emitBox(object, irDynamic()));
}

/** The value of `expr` where it is an `import.meta`, of the module whose object's home `homeOf` answers. */
export function lowerImportMeta(
  expr: ts.Expression,
  builder: IrFunctionBuilder,
  homeOf: (() => ImportMetaHome | undefined) | undefined,
): IrValueId | undefined {
  if (!isImportMeta(expr)) return undefined;
  const home = homeOf?.();
  const member = hostImportMetaMember(expr, home);
  if (member !== undefined)
    throw new IrUnsupportedError(
      "type-resolution-unsupported",
      "build",
      `import.meta${member}: a compiled module has no file`,
    );
  return home && builder.emitGlobalGet(home.globalRef, home.type);
}
