// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) What is known of a value: the types it can have, or why nothing is. The operators give the types of a result
// from those of the operands.
import type ts from "typescript";
import type { ShortCircuitOperator } from "../../control-flow/logical-select.js";
import { ts as api } from "../../../ts-api.js";
import type { AbstractObject } from "./objects.js";

/** (#9864) The reasons of an open value that a report explains to the author of the program. */
export const Reason = {
  json: "what a JSON text holds",
  unseenCaller: "value from outside the file",
  unspelledKey: "built-in property under a key that is not spelled",
  codeOfText: "what a text gives as code",
  awaited: "awaited value",
  caught: "error from outside the file",
  caughtProperty: "property of an error that the engine throws",
  made: "object that a function outside the file makes",
  name: "global or imported name",
  answer: "result of a function that the file does not create",
  /** Some code may store in it; in honest code it holds the built-in all the same. */
  writtenGlobal: "global name that the file writes",
} as const;

/** Why nothing is known: the kind of value that is open, and the place it comes from. */
export interface Open {
  readonly reason: string;
  readonly at: ts.Node;
  readonly from: number;
}

/**
 * (#9067) What an open value may be, one bit for each. An audit takes a value for harmless only where its place in the
 * code says so: `open` without one means `reached`.
 */
export const From = {
  /** What the caller of the file gives, or something new. */
  given: 1,
  /** What `new` on an unknown class made with arguments: with `Function` for the class, a function made of a text. */
  made: 2,
  /** A property of an object of the caller that has the name of a method of the language, and may be that method. */
  method: 4,
  host: 8,
  /** `require`. */
  loader: 16,
  /** Whatever a prototype, or a key that is not spelled, leads to. */
  reached: 32,
  /** What running a text as code gives. */
  code: 64,
} as const;

/** The bits of `Open.from` behind those above: which boxes of a program had the value (`box-audit.ts`). */
export const FIRST_BOX = 7;
export const BOXES = -1 << FIRST_BOX;

const hasBox = ({ from }: Open): boolean => (from & BOXES) !== 0;

/**
 * The first reason stays, so that a repeated join is stable. A value without a box can be of any, also next to one that
 * has some.
 */
export function wider(first: Open | undefined, second: Open | undefined): Open | undefined {
  if (!first || !second) return first ?? second;
  const from = first.from | second.from | (hasBox(first) === hasBox(second) ? 0 : BOXES);
  return from === first.from ? first : { ...first, from };
}

/** A primitive type or an object the file does not show, by name; or an object the file creates. */
export type Type = string | AbstractObject;

/** The types a value can have. None at all is a place no value reaches; an open value can have any other type too. */
export interface Known {
  readonly types: ReadonlySet<Type>;
  readonly open?: Open;
}

/** An object whose properties are not told apart. */
export const OBJECT = "Record<string, any>";
/** An array, whose elements are asked for apart. */
export const ARRAY = "any[]";

export const NONE: Known = { types: new Set() };
/** No value can be there. */
export const isNothing = ({ types, open }: Known): boolean => types.size === 0 && !open;
export const only = (...types: Type[]): Known => ({ types: new Set(types) });
export const NUMBER = only("number");
/** A number that is certainly an int32 and not -0; it can stand next to "number", which covers it. */
export const INT32 = only("int32");
/**
 * (#10720) A number that is most often an int32, by the operation that gives it, as the sum of two int32s. That is a guess,
 * which chooses how something is stored, and proves no more than "number" does.
 */
export const WHOLE = only("whole");
export const STRING = only("string");
export const BOOLEAN = only("boolean");
export const UNDEFINED = only("undefined");
const NUMERIC = only("number", "bigint");

/** The keys that lead from an ordinary object to one of the language. */
export const LEADING_KEYS = ["__proto__", "constructor"] as const;
export type LeadingKey = (typeof LEADING_KEYS)[number];
/** (#9698) What such a key and a text can have to do with each other: the text is all of it, has more around it, or less. */
export type Share = "all" | "around" | "piece";
/** The types that a text has beside "string" where it can be one of these. */
const LEADING_TEXTS: ReadonlyMap<Type, { readonly key: LeadingKey; readonly share: Share }> = new Map(
  LEADING_KEYS.flatMap((key) =>
    (["all", "around", "piece"] as const).map((share) => [`${share} "${key}"`, { key, share }]),
  ),
);
export const leadingText = (key: LeadingKey, share: Share = "all"): Known => only("string", `${share} "${key}"`);
export const leadingOf = (type: Type) => LEADING_TEXTS.get(type);
export const isText = (type: Type): boolean => type === "string" || LEADING_TEXTS.has(type);
/** What is known of the value, where nobody asks which text it is. */
export const withoutLeadingTexts = (known: Known): Known =>
  [...known.types].some((type) => LEADING_TEXTS.has(type)) ? keep(known, (type) => !LEADING_TEXTS.has(type)) : known;

const PRIMITIVES: ReadonlySet<Type> = new Set([
  "number",
  "int32",
  "whole",
  "string",
  "boolean",
  "undefined",
  "null",
  "bigint",
  "symbol",
  ...LEADING_TEXTS.keys(),
]);
export const isNullish = (type: Type): boolean => type === "undefined" || type === "null";
export const mayBeNullish = ({ types }: Pick<Known, "types">): boolean => [...types].some(isNullish);
export const isPrimitive = (type: Type): type is string => PRIMITIVES.has(type);
export const isNumber = (type: Type): boolean => type === "number" || isWhole(type);
export const isWhole = (type: Type): boolean => type === "int32" || type === "whole";
/** Every value it can be has such a type, and it can be one. */
export const onlyHolds = ({ types, open }: Known, isSuch: (type: Type) => boolean): boolean =>
  !open && types.size > 0 && [...types].every(isSuch);
export const canBeFalsy = (type: Type): boolean => PRIMITIVES.has(type) && type !== "symbol";

export const open = (reason: string, at: ts.Node, from: number = From.reached): Known => ({
  types: NONE.types,
  open: { reason, at, from },
});

export const objectsOf = ({ types }: Known): AbstractObject[] => [...types].filter((type) => typeof type !== "string");

export const isArray = (type: Type): boolean => typeof type !== "string" && type.name === ARRAY && !type.isBuiltIn;

/**
 * An object can inherit from an array without being one: what a literal or `new` on a function makes stays an ordinary
 * object with any prototype. Typed arrays, Sets and `arguments` do not even inherit.
 */
export const canBeArray = (type: Type): boolean => {
  if (typeof type === "string" || !type.inheritsFrom("Array.prototype")) return false;
  const { at } = type.origin;
  return isArray(type) || typeof at === "string" || !(api.isFunctionLike(at) || api.isObjectLiteralExpression(at));
};

/** The objects that the file creates. */
export const ownObjects = (known: Known): AbstractObject[] => objectsOf(known).filter(({ isBuiltIn }) => !isBuiltIn);

/** The value where it is an object. */
export const objectPart = (known: Known): Known => ({ types: new Set(objectsOf(known)), open: known.open });

/** What is left of the value without the types it is known to have. */
export const openPart = ({ open }: Known): Known => ({ types: NONE.types, open });

export function join(...parts: readonly Known[]): Known {
  const types = new Set<Type>();
  let open: Open | undefined;
  for (const part of parts) {
    for (const type of part.types) types.add(type);
    open = wider(open, part.open);
  }
  return { types, open };
}

/** What is left of a value of which both hold. */
export function meet(one: Known, other: Known): Known {
  if (one.open || other.open) return one.open ? other : one;
  const numbersOf = ({ types }: Known): Type[] => [...types].filter(isNumber);
  const areInt32s = numbersOf(one).every((type) => type === "int32");
  const numbers = numbersOf(one).length > 0 && numbersOf(other).length > 0 ? numbersOf(areInt32s ? one : other) : [];
  const shared = [...other.types].filter((type) => !isNumber(type) && one.types.has(type));
  return only(...numbers, ...shared);
}

export const keep = ({ types, open }: Known, holds: (type: Type) => boolean): Known => ({
  types: new Set([...types].filter(holds)),
  open,
});

export const map = ({ types, open }: Known, change: (type: Type) => Type): Known => ({
  types: new Set([...types].map(change)),
  open,
});

/** The value where it is neither undefined nor null, as after a property of it was read. */
export const present = (known: Known): Known => keep(known, (type) => !isNullish(type));

/** ToNumeric of one operand: only a bigint, or an object that converts to one, gives a bigint. */
export function numeric({ types, open }: Known): Known {
  if (open) return NUMERIC;
  return join(...[...types].map(numericOf));
}

function numericOf(type: Type): Known {
  if (type === "bigint") return only(type);
  if (type === "number" || isText(type)) return NUMBER;
  return isPrimitive(type) ? WHOLE : NUMERIC;
}

/** What an operation gives for two operands that ToNumeric answered. A number and a bigint do not mix: it throws. */
function combined({ types: left }: Known, { types: right }: Known): Known {
  const both = (type: Type): Known => (left.has(type) && right.has(type) ? only(type) : NONE);
  const isMixed = (left.has("number") && right.has("whole")) || (left.has("whole") && right.has("number"));
  return join(both("bigint"), both("whole"), both("number"), isMixed ? NUMBER : NONE);
}

export const arithmetic = (left: Known, right: Known): Known => combined(numeric(left), numeric(right));

/** The result of an operation that seldom gives an int32 for whole numbers. */
export const fraction = (value: Known): Known => map(value, (type) => (type === "whole" ? "number" : type));

export const isString = (known: Known): boolean => onlyHolds(known, isText);

/** What `+` converts one operand to before it adds. */
function addend({ types, open }: Known): Known {
  if (open) return join(STRING, NUMERIC);
  return join(
    ...[...types].map((type) =>
      isText(type) ? STRING : PRIMITIVES.has(type) ? numericOf(type) : join(STRING, NUMERIC),
    ),
  );
}

export function add(left: Known, right: Known): Known {
  if (isString(left) || isString(right)) return STRING;
  const [a, b] = [addend(left), addend(right)];
  const strings = a.types.has("string") || b.types.has("string") ? STRING : NONE;
  return join(strings, combined(a, b));
}

/** `a && b`, `a || b` and `a ?? b`, whose value is one of the two. */
export function logical(operator: ShortCircuitOperator, left: Known, right: Known): Known {
  const isAnd = operator === api.SyntaxKind.AmpersandAmpersandToken;
  return join(isAnd ? keep(left, canBeFalsy) : present(left), right);
}

const ownedBy = (owner: string, isSuch: (type: Type) => boolean) =>
  Object.fromEntries([...PRIMITIVES].filter(isSuch).map((type) => [type, owner]));

/** The prototype whose properties a primitive value has, for all but undefined and null. */
export const PROTOTYPE_OWNERS: Readonly<Record<string, string>> = {
  ...ownedBy("String", isText),
  ...ownedBy("Number", isNumber),
  boolean: "Boolean",
  bigint: "BigInt",
  symbol: "Symbol",
};

/** `value`, with what `initializer` gives in place of undefined. */
export function orDefault(value: Known, initializer: () => Known): Known {
  const given = keep(value, (type) => type !== "undefined");
  return value.types.has("undefined") || value.open ? join(given, initializer()) : given;
}
