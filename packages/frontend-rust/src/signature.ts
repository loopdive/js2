// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How a function takes its arguments and gives its result. An argument is passed as its numbers, or as the address of
 * a copy that belongs to the function. A result of one number is returned; any other one goes to an address that comes
 * first among the parameters.
 */
import type { Signature } from "@loopdive/js2-core/frontend/addressed-module.js";
import type { NumberKind as Carrier } from "@loopdive/js2-core/ir/core/machine-operators.js";
import type { Body, RustFunction, RustType, TypeIndex } from "./mir.js";
import { carrierOf } from "./numbers.js";

/** The type of a function that gives nothing back. */
export const NOTHING: RustType = { name: "()", size: 0, align: 1, pieces: [] };

export const isInMemory = ({ pieces }: RustType): boolean => pieces === undefined;
export const returnsInMemory = ({ pieces }: RustType): boolean => pieces?.length !== 0 && pieces?.length !== 1;

/** A value of no fixed size is its address and its metadata. */
const passedAs = ({ pieces, tail }: RustType): readonly Carrier[] =>
  pieces ? pieces.map(([, kind]) => carrierOf(kind)) : tail ? ["i32", "i32"] : ["i32"];

export function signatureOf(parameters: readonly RustType[], result: RustType): Signature {
  const passed = parameters.flatMap(passedAs);
  if (returnsInMemory(result)) return { parameters: ["i32", ...passed], result: undefined };
  const [only] = result.pieces!;
  return { parameters: passed, result: only && carrierOf(only[1]) };
}

/** The types of the parameters as a caller sees them. */
export function parameterTypes({ locals, parameters, spread, callerLocation }: Body): TypeIndex[] {
  const all = locals.slice(1, parameters + 1);
  if (spread) all.splice(spread.local - 1, 1, ...spread.fields.map(([, type]) => type));
  return callerLocation === undefined ? all : [...all, callerLocation];
}

export function signatureOfFunction({ body, signature }: RustFunction, types: readonly RustType[]): Signature {
  const [parameters, result] = body
    ? [parameterTypes(body), body.locals[0]!]
    : [signature?.parameters ?? [], signature?.result];
  const type = result === undefined ? undefined : types[result];
  return signatureOf(
    parameters.map((index) => types[index]!),
    type ?? NOTHING,
  );
}

export const keyOf = ({ parameters, result }: Signature): string => `${parameters.join()}:${result ?? ""}`;
