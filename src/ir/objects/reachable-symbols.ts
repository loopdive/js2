// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9842) The well-known symbols a program may hold as a value: `ProgramObjects.reachableSymbols`. */
import { isNonReferenceName } from "../../shared/binding-writes.js";
import { isInertIntrinsicUse, memberOn } from "../../shared/intrinsic-prototype-writes.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import {
  WELL_KNOWN_SYMBOLS,
  wellKnownSymbolNamed,
  type WellKnownSymbolName,
} from "../../runtime/contracts/well-known-symbols.js";
import { ts } from "../../ts-api.js";
import { isLibrarySource } from "../realm-library/program-parts.js";
import type { ProgramObjects } from "../program/dynamic-value-kinds.js";
import { isNameOrText } from "./key-values.js";
import { memberName, wellKnownSymbolRead } from "./well-known-symbol-reads.js";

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

/** Whether `node` is a use of the name `Symbol` that may give the program `Symbol` itself. */
export const givesSymbolItself = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && node.text === "Symbol" && !isNonReferenceName(node) && handsSymbolOn(node);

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
    handedOn ||= givesSymbolItself(node);
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  if (handedOn) return WELL_KNOWN_SYMBOLS;
  if (listsKeys) for (const name of WELL_KNOWN_SYMBOLS) if (name !== "isConcatSpreadable") reached.add(name);
  return namesSymbol ? reached : new Set([...reached].filter((name) => !REGEXP_SYMBOLS.has(name)));
}
