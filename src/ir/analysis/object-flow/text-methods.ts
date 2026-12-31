// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) The methods with which a program can have a say in how the console prints an object.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import { objectsOf } from "./known.js";
import { type AbstractObject, SYMBOL } from "./objects.js";

/** The console calls them for `%s` and `%d`, which most programs have in some text. */
const ALWAYS = ["toString", "valueOf", "toLocaleString"];

/** `"%j"`, and what becomes that with another text or with less, as `"%" + letter` or `"%-j".replace("-", "")`. */
const JSON_DIRECTIVE = /%($|(?![sdifoOc%]).*j)/s;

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

/** What the console reads of an error where it only lists the properties of other objects. */
const READ_OF_ERRORS = ["name", "message", "stack"];

const inChain = (object: AbstractObject, name: string): boolean =>
  [...object.chain()].some((above) => above.stores(name));

/** What code of the file has a say in as the console prints the objects, going by the `methods` that this can find. */
export function writersAmong(
  printed: ReadonlySet<AbstractObject>,
  methods: ReadonlySet<string>,
): readonly AbstractObject[] {
  const writers = [...printed].flatMap((object) => writersOf(object, methods));
  // `toJSON` gets the key under which the object stands, so what holds it is read by the language alone.
  const hasOwnJson = methods.has("toJSON") && writers.some((object) => inChain(object, "toJSON"));
  return hasOwnJson ? [...printed, ...writers] : writers;
}

/** (#10719) Whether the console finds the name there, or a method that a key which the file does not spell can have given it. */
function canSay(above: AbstractObject, name: string): boolean {
  if (name === SYMBOL || above.names()?.includes(name)) return true;
  const { types, open } = above.gained(name);
  return open !== undefined || [...types].some((type) => typeof type !== "string" && type.code !== undefined);
}

/** The object, where it is one of these, and the function whose name is read for it. */
function writersOf(object: AbstractObject, methods: ReadonlySet<string>): readonly AbstractObject[] {
  const chain = [...object.chain()];
  // The name of its class is read, whatever is stored there.
  const makers = chain
    .flatMap((above) => objectsOf(above.gained("constructor")))
    .filter((maker) => maker.code !== undefined && maker.stores("name"));
  const isError = object.inheritsFrom("Error.prototype");
  // `%j` reads the properties of the object itself.
  const isRead = (above: AbstractObject, accessor: string): boolean =>
    accessor === "" || (above === object && methods.has("toJSON")) || (isError && READ_OF_ERRORS.includes(accessor));
  const writesItself = (above: AbstractObject): boolean =>
    [...methods].some((name) => above.stores(name) && canSay(above, name)) ||
    [...above.accessorNames()].some((name) => isRead(above, name));
  return makers.length > 0 || chain.some(writesItself) ? [object, ...makers] : [];
}
