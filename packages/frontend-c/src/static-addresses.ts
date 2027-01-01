// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Calculates the addresses that the variables of a program can start with. */
import { constantOf, convertedConstant } from "./constants.js";
import type { Expression } from "./syntax.js";
import { type CType, decayed, memberOf, sizeOf, TEXT, UNSIGNED } from "./types.js";

export interface PlacedVariable {
  readonly type: CType;
  readonly address: number;
}

export interface StaticPlaces {
  /** The variable outside of functions that a name stands for. */
  variable(name: string): PlacedVariable | undefined;
  /** The address of a string. */
  text(bytes: Uint8Array): number;
}

/** The value of the expression, which is an address, and its type; undefined where only the program can calculate it. */
export function staticAddress(expression: Expression, places: StaticPlaces): PlacedVariable | undefined {
  const constant = constantOf(expression);
  if (constant) return { type: constant.type, address: Number(convertedConstant(constant, UNSIGNED).value) };
  switch (expression.kind) {
    case "text":
      return { type: TEXT, address: places.text(expression.bytes) };
    case "cast": {
      const value = staticAddress(expression.value, places);
      return value && { type: expression.type, address: value.address };
    }
    case "unary": {
      const place = expression.operator === "&" ? staticPlace(expression.value, places) : undefined;
      return place && { type: { kind: "pointer", to: place.type }, address: place.address };
    }
    case "binary": {
      const { operator, left, right } = expression;
      return operator === "+" || operator === "-" ? moved(left, right, operator === "+" ? 1 : -1, places) : undefined;
    }
    default: {
      const place = staticPlace(expression, places);
      if (place?.type.kind === "function") return { type: { kind: "pointer", to: place.type }, address: place.address };
      return place?.type.kind === "array" ? { type: decayed(place.type), address: place.address } : undefined;
    }
  }
}

function moved(base: Expression, by: Expression, sign: 1 | -1, places: StaticPlaces): PlacedVariable | undefined {
  const start = staticAddress(base, places);
  const count = constantOf(by)?.value;
  if (start?.type.kind !== "pointer" || typeof count !== "bigint") return undefined;
  return { type: start.type, address: start.address + sign * Number(count) * (sizeOf(start.type.to) ?? 1) };
}

function staticPlace(expression: Expression, places: StaticPlaces): PlacedVariable | undefined {
  switch (expression.kind) {
    case "name":
      return expression.local === undefined ? places.variable(expression.name) : undefined;
    case "index": {
      const element = moved(expression.base, expression.index, 1, places);
      return element?.type.kind === "pointer" ? { type: element.type.to, address: element.address } : undefined;
    }
    case "member": {
      const struct = expression.arrow ? undefined : staticPlace(expression.base, places);
      const member = struct?.type.kind === "struct" ? memberOf(struct.type, expression.name) : undefined;
      return member && { type: member.type, address: struct!.address + member.offset };
    }
    default:
      return undefined;
  }
}
