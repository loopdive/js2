// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The well-known symbols of a program: those whose property the source reads (`ProgramObjects.symbolKeys`), spelled or
 * by its syntax, and those it may hold as a value (`ProgramObjects.reachableSymbols`).
 */
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ARRAY_UNSCOPABLES } from "../../shared/contracts/array-unscopables.js";
import { isInertIntrinsicUse, memberOn } from "../../shared/intrinsic-prototype-writes.js";
import { isInWithBody, isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import {
  WELL_KNOWN_SYMBOLS,
  wellKnownSymbolNamed,
  type WellKnownSymbolName,
} from "../../runtime/contracts/well-known-symbols.js";
import { ts } from "../../ts-api.js";
import type { RealmFamily } from "../program/builtin-prototype-keys.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import { holdsDisposableStacks, type ProgramObjects } from "../program/dynamic-value-kinds.js";
import type { MemberAccess } from "./inherited-member-reads.js";
import { isNameOrText } from "./key-values.js";

/** The name a member access spells: the `m` of `x.m` or `x["m"]`. */
const memberName = (access: MemberAccess): string | undefined => {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  return ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined;
};

/** The member of the identifier `Symbol` that `node` reads by its name. */
export const symbolMember = (node: ts.Node): string | undefined => {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const owner = skipOuterExpressions(node.expression);
  return ts.isIdentifier(owner) && owner.text === "Symbol" ? memberName(node) : undefined;
};

/** The well-known symbol `node` reads off the name `Symbol`. */
export const wellKnownSymbolRead = (node: ts.Node): WellKnownSymbolName | undefined => {
  const member = symbolMember(node);
  return member === undefined ? undefined : wellKnownSymbolNamed(member);
};

/** (#8591) Whether `node` declares resources, whose disposal calls the method it reads by a well-known symbol. */
export const disposes = (node: ts.Node): boolean =>
  ts.isVariableDeclarationList(node) && isResourceDeclarationList(node);

/**
 * (#9759) Whether HasBinding of `node`'s name asks an array's @@unscopables object (§9.1.1.2.1): the name is in a `with`
 * body and one that Array.prototype[@@unscopables] lists, so the program needs symbol keys without spelling `Symbol`.
 */
export const asksArrayUnscopables = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && ARRAY_UNSCOPABLES.includes(node.text) && isInWithBody(node, true);

const DISPOSAL_SYMBOLS = ["dispose", "asyncDispose"] as const;

/** The well-known symbols whose property `node` reads: by name, by HasBinding of a `with`, or to dispose a resource. */
export function wellKnownSymbolsRead(node: ts.Node): readonly WellKnownSymbolName[] {
  if (ts.isWithStatement(node)) return ["unscopables"];
  if (disposes(node)) return DISPOSAL_SYMBOLS;
  const name = wellKnownSymbolRead(node);
  return name === undefined ? [] : [name];
}

/** (#8791) A disposable stack reads the disposal symbols too, and the disposer of an iterator calls its `return`. */
export function reserveIteratorDisposers(
  realmFamilies: ReadonlySet<RealmFamily>,
  symbolKeys: Set<WellKnownSymbolName>,
  methodValues: Set<string>,
): void {
  if (holdsDisposableStacks(realmFamilies)) for (const name of DISPOSAL_SYMBOLS) symbolKeys.add(name);
  if (DISPOSAL_SYMBOLS.some((name) => symbolKeys.has(name))) methodValues.add("return");
}

/** `ProgramObjects.symbolKeys`: (#8323) the conversion of an object reads @@toPrimitive (§7.1.1), which a Date has. */
export function symbolKeyFacts(
  spelled: ReadonlySet<WellKnownSymbolName>,
  convertsDates: boolean,
): Pick<ProgramObjects, "symbolKeys"> {
  const symbolKeys = convertsDates ? new Set([...spelled, "toPrimitive" as const]) : spelled;
  return symbolKeys.size > 0 ? { symbolKeys } : {};
}

/** The statics that answer an object's symbol keys, so that no program need spell one. */
const SYMBOL_KEY_STATICS: ReadonlySet<string> = new Set([
  "getOwnPropertySymbols",
  "getOwnPropertyDescriptors",
  "ownKeys",
]);

/** The members of `Symbol` beside the well-known ones that are not it; libraries look for an `observable` there. */
const OTHER_SYMBOL_MEMBERS: ReadonlySet<string> = new Set(["for", "keyFor", "prototype", "observable"]);

/** Whether the use of `Symbol` at `node` may give the program `Symbol` itself, from which it can read any member. */
function handsSymbolOn(node: ts.Identifier): boolean {
  if (!isInertIntrinsicUse(node)) return true;
  const access = memberOn(node);
  const member = access && memberName(access);
  if (member !== undefined && wellKnownSymbolNamed(member) === undefined && !OTHER_SYMBOL_MEMBERS.has(member))
    return true;
  // A symbol, as `Symbol()` or `Symbol.iterator`, and `Symbol.prototype` lead back by their `constructor`.
  const { parent } = node;
  const made = access ?? (ts.isCallExpression(parent) ? parent : undefined);
  const next = made && memberOn(made);
  return (
    (next !== undefined && memberName(next) === "constructor") ||
    (member === "prototype" && !isInertIntrinsicUse(access!))
  );
}

/** Whether `node` may read a static that lists symbol keys: by its name, or by a key made at run time. */
const mayListSymbolKeys = (node: ts.Node): boolean =>
  isNameOrText(node)
    ? SYMBOL_KEY_STATICS.has(node.text)
    : ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "Object" || node.expression.text === "Reflect") &&
      memberName(node) === undefined;

/** The symbols whose names say little else, so that the bare word counts: no method of a built-in has such a name. */
const TELLING_NAMES = [
  "species",
  "isConcatSpreadable",
  "hasInstance",
] as const satisfies readonly WellKnownSymbolName[];

const REGEXP_SYMBOLS: ReadonlySet<WellKnownSymbolName> = new Set(REGEXP_SYMBOL_METHODS.map(({ name }) => name));

/** How a program may come to hold `Symbol`: it names it, a read of the global object may answer it, or it has proxies. */
export interface SymbolRoutes extends Pick<ProgramObjects, "namesSymbol" | "realmFamilies"> {
  readonly readsGlobal: (name: string) => boolean;
}

/**
 * (#8389, #9842) `ProgramObjects.reachableSymbols`: those that `Symbol.<name>` spells, or a word of
 * {@link TELLING_NAMES}. All of them where a proxy's traps are handed every symbol a built-in reads, or where the program
 * may hold `Symbol` itself. The keys of a built-in tell the symbols it has; none has an @@isConcatSpreadable, and no
 * library of js2 hands such keys on. A program that does not name `Symbol` has no RegExp method under one.
 *
 * Not seen: a program that reads `Symbol` as the `constructor` of a symbol it does not write there as `Symbol()` or
 * `Symbol.<name>`, or `Object` under another name, and then makes the key of the member at run time.
 */
export function reachableSymbols(
  sourceFiles: readonly ts.SourceFile[],
  { namesSymbol, readsGlobal, realmFamilies }: SymbolRoutes,
): ReadonlySet<WellKnownSymbolName> {
  if (realmFamilies.has("proxy") || readsGlobal("Symbol")) return WELL_KNOWN_SYMBOLS;
  const reached = new Set<WellKnownSymbolName>();
  let handedOn = false;
  let listsKeys = false;
  const visit = (node: ts.Node): void => {
    const symbol = wellKnownSymbolRead(node);
    if (symbol !== undefined) reached.add(symbol);
    // @@split constructs by %RegExp%'s @@species, which this symbol can replace.
    if (symbol === "species") reached.add("split");
    if (isNameOrText(node)) for (const name of TELLING_NAMES) if (node.text === name) reached.add(name);
    listsKeys ||= mayListSymbolKeys(node) && !isLibrarySource(node.getSourceFile());
    handedOn ||= ts.isIdentifier(node) && node.text === "Symbol" && !isNonReferenceName(node) && handsSymbolOn(node);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  if (handedOn) return WELL_KNOWN_SYMBOLS;
  if (listsKeys) for (const name of WELL_KNOWN_SYMBOLS) if (name !== "isConcatSpreadable") reached.add(name);
  return namesSymbol ? reached : new Set([...reached].filter((name) => !REGEXP_SYMBOLS.has(name)));
}
