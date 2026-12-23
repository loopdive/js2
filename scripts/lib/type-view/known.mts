// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) What is known of a value: the types it can have, or why nothing is. The operators give the types of a result
// from those of the operands.
import type ts from "typescript";
import type { ShortCircuitOperator } from "../../../src/ir/control-flow/logical-select.ts";
import { ts as api } from "../../../src/ts-api.ts";
import { OBJECT } from "./observe.mts";

/** Why nothing is known: the kind of value that is open, and the place it comes from. */
export interface Open {
  readonly reason: string;
  readonly at: ts.Node;
}

/** The types a value can have. None at all is a place no value reaches. */
export interface Known {
  readonly types: ReadonlySet<string>;
  readonly open?: Open;
}

export const NONE: Known = { types: new Set() };
export const only = (...types: string[]): Known => ({ types: new Set(types) });
export const NUMBER = only("number");
export const STRING = only("string");
export const BOOLEAN = only("boolean");
export const UNDEFINED = only("undefined");
const NUMERIC = only("number", "bigint");
export const FUNCTION = only("Function");
export const AN_OBJECT = only(OBJECT);
export const ARRAY = only("any[]");

const PRIMITIVES = new Set(["number", "string", "boolean", "undefined", "null", "bigint", "symbol"]);
const NULLISH = new Set(["undefined", "null"]);
const isNullish = (type: string): boolean => NULLISH.has(type);
const canBeFalsy = (type: string): boolean => PRIMITIVES.has(type) && type !== "symbol";

export const open = (reason: string, at: ts.Node): Known => ({ types: NONE.types, open: { reason, at } });

/** The first operand's reason stays, so that a repeated join is stable. */
export function join(...parts: readonly Known[]): Known {
  return parts.find((part) => part.open !== undefined) ?? { types: new Set(parts.flatMap((part) => [...part.types])) };
}

export function keep(known: Known, holds: (type: string) => boolean): Known {
  return known.open ? known : { types: new Set([...known.types].filter(holds)) };
}

/** ToNumeric of one operand: only a bigint, or an object that converts to one, gives a bigint. */
export function numeric({ types, open }: Known): Known {
  if (open) return NUMERIC;
  return join(...[...types].map((type) => (type === "bigint" ? only(type) : PRIMITIVES.has(type) ? NUMBER : NUMERIC)));
}

/** A number and a bigint do not mix: such an operation throws. */
export function arithmetic(left: Known, right: Known): Known {
  const other = numeric(right);
  return keep(numeric(left), (type) => other.types.has(type));
}

export const isString = ({ types, open }: Known): boolean => !open && types.size === 1 && types.has("string");

/** What `+` converts one operand to before it adds. */
function addend({ types, open }: Known): Known {
  if (open) return join(STRING, NUMERIC);
  return join(
    ...[...types].map((type) =>
      type === "string" ? STRING : PRIMITIVES.has(type) ? numeric(only(type)) : join(STRING, NUMERIC),
    ),
  );
}

export function add(left: Known, right: Known): Known {
  if (isString(left) || isString(right)) return STRING;
  const [a, b] = [addend(left), addend(right)];
  const strings = a.types.has("string") || b.types.has("string") ? STRING : NONE;
  return join(
    strings,
    keep(a, (type) => type !== "string" && b.types.has(type)),
  );
}

/** `a && b`, `a || b` and `a ?? b`, whose value is one of the two. */
export function logical(operator: ShortCircuitOperator, left: Known, right: Known): Known {
  const isAnd = operator === api.SyntaxKind.AmpersandAmpersandToken;
  return join(keep(left, isAnd ? canBeFalsy : (type) => !isNullish(type)), right);
}
