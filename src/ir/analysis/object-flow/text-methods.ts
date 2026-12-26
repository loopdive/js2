// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) The methods with which a program can have a say in how the console prints an object.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import { type AbstractObject, SYMBOL } from "./objects.js";
import { isPlainBelow } from "./sealed-layouts.js";

/** The console calls them for `%s` and `%d`, which most programs have in some text. */
const ALWAYS = ["toString", "valueOf", "toLocaleString"];

/** `"%j"`, and what becomes that with another text, as `"%" + letter`. */
const JSON_DIRECTIVE = /%(j|$)/;

/** What gives a symbol that the console looks for, `util.inspect.custom` among them, or symbols that may be one of them. */
const SYMBOL_SOURCES: ReadonlySet<string> = new Set([
  "toPrimitive",
  "toStringTag",
  "custom",
  "getOwnPropertySymbols",
  "ownKeys",
]);

/** Whether `name` is the global `Symbol` in another use than `Symbol("text")` or `Symbol.iterator`, whose name tells all. */
function handsOutSymbols(name: ts.Identifier): boolean {
  const { parent } = name;
  if (name.text !== "Symbol") return false;
  if (api.isPropertyAccessExpression(parent) && parent.expression === name) return parent.name.text === "for";
  return !(api.isCallExpression(parent) && parent.expression === name);
}

/**
 * The keys of the methods that the console can find. A text that the program has made of others can hold `%j` too: of a
 * struct with `toJSON` the console then says so by an error (`stdlib/console/structs.ts`).
 */
export function textMethodsIn(sources: Iterable<ts.SourceFile>): Set<string> {
  const found = new Set(ALWAYS);
  const visit = (node: ts.Node): void => {
    if (api.isStringLiteralLike(node) || api.isTemplateLiteralToken(node)) {
      if (JSON_DIRECTIVE.test(node.text)) found.add("toJSON");
      if (SYMBOL_SOURCES.has(node.text)) found.add(SYMBOL);
    } else if (api.isIdentifier(node) && (SYMBOL_SOURCES.has(node.text) || handsOutSymbols(node))) found.add(SYMBOL);
    api.forEachChild(node, visit);
  };
  for (const source of sources) visit(source);
  return found;
}

const OF_PLUS: ReadonlySet<string> = new Set(["toString", "valueOf", SYMBOL]);

/** Whether `+` turns the object into "[object Object]", and looks at nothing that it holds. */
export const hasNoText = (object: AbstractObject): boolean => isPlainBelow(object) && !writesItself(object, OF_PLUS);

/** Whether code of the file has a say in how the object is printed. */
export const writesItself = (object: AbstractObject, methods: ReadonlySet<string>): boolean =>
  [...object.chain()].some((above) => [...methods].some((name) => above.stores(name)));
