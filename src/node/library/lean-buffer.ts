// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * js2's lean `Buffer` (`scripts/node/lib/runtime/lean/buffer.js`) for a server on the lean `http` that uses nothing
 * beyond it. The compiler follows no value through Node's own, and then nothing in the program has fixed fields (#10708).
 */
import { ts } from "../../ts-api.js";
import { leanModule } from "./lean-module.js";
import { isMemberName } from "./module-names.js";
import { memberOf, words } from "./named-members.js";
import type { ModuleUses } from "./outline.js";

export const BUFFER = "buffer";
const NAME = "Buffer";
export const LEAN_BUFFER = "lean/buffer";

/** Node's modules that hand out buffers of Node's own class, with the members that do. */
const GIVING: Readonly<Record<string, ReadonlySet<string> | "all">> = {
  fs: "all",
  "fs/promises": "all",
  querystring: words("unescapeBuffer"),
  url: words("fileURLToPathBuffer"),
};
/** Of the class: what it has itself. */
const STATICS = words("alloc allocUnsafe allocUnsafeSlow byteLength compare concat from isBuffer isEncoding of");
/** Names of members that a buffer of Node has and this one lacks; `constructor` leads to the class. */
const LACKING =
  /^(?:constructor|(?:read|write)(?:Big)?(?:U?[Ii]nt|Float|Double)\w*|(?:ascii|base64|base64url|hex|latin1|ucs2|utf8)(?:Slice|Write)|swap(?:16|32|64))$/;

/** Whether a program can make such a name of `text`, as in `bytes["read" + type]()`. */
const isPartOfLacking = (text: string): boolean =>
  LACKING.test(text) || /^(?:read|write)$|(?:Int(?:8|16|32|64)?|Float|Double)(?:LE|BE)?$/.test(text);

/** Whether `node`, which names the class, does with it what only Node's allows: to call it, to extend it, to hand it on, to rename it. */
function isClassBeyond(node: ts.Identifier): boolean {
  const named = isMemberName(node) && ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
  const { parent } = named;
  const member = memberOf(parent);
  if (member !== undefined && (parent as ts.PropertyAccessExpression).expression === named) return !STATICS.has(member);
  if (ts.isBinaryExpression(parent)) return parent.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword;
  if (ts.isImportSpecifier(parent) || ts.isBindingElement(parent)) return parent.propertyName !== undefined;
  return !ts.isTypeOfExpression(parent) && !ts.isTypeReferenceNode(parent);
}

/** Whether `source` names something that Node's `Buffer` has and the lean one lacks, of whatever object. */
function goesBeyondBuffer(source: ts.SourceFile): boolean {
  const visit = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node)) {
      return node.text === NAME ? isClassBeyond(node) : LACKING.test(node.text);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return isPartOfLacking(node.text);
    return ts.forEachChild(node, visit) ?? false;
  };
  return visit(source);
}

const takesOne = (taken: ReadonlySet<string> | "all", names: ReadonlySet<string> | "all"): boolean =>
  taken === "all" || names === "all" || [...names].some((name) => taken.has(name));

/** Whether the lean `Buffer` does for a program that takes `uses` of the modules of Node. */
export function isLeanBufferEnough(uses: ModuleUses, sources: readonly ts.SourceFile[]): boolean {
  const own = uses.get(BUFFER) ?? new Set();
  if (own === "all" || [...own].some((name) => name !== NAME)) return false;
  if (Object.entries(GIVING).some(([id, names]) => uses.has(id) && takesOne(uses.get(id)!, names))) return false;
  return !sources.some(goesBeyondBuffer);
}

/** The module `buffer` for a program that takes `names` of it. */
export const leanBufferModule = (names: Iterable<string>): string =>
  leanModule(BUFFER, LEAN_BUFFER, words(NAME), [NAME, ...names]);
