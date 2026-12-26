// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9765) What the functions of typed arrays and of buffers give, store and call.
import { join, type Known, NONE, objectsOf, only, UNDEFINED } from "../known.js";
import { ARRAYS, forEach, sort, taken } from "./arrays.js";
import { type Call, insert, itself, type Row } from "./calls.js";

/** The constructors of typed arrays and buffers, and their prototypes. */
const KIND = /^(\w+(?:Array|Buffer))(?:\.prototype)?$/;

/** A new typed array or buffer of the kind that the function runs on. */
function another({ self, at, in: builtIns }: Call): Known {
  const paths = objectsOf(self).flatMap((object) => [...object.chain()].map(({ origin }) => origin.at));
  const kinds = paths.map((path) => (typeof path === "string" ? KIND.exec(path)?.[1] : undefined));
  return join(...kinds.map((kind) => (kind ? only(builtIns.make(kind, at)) : NONE)));
}

/** It takes the elements away from a buffer that views can be on. */
const shortened =
  (result: (call: Call) => Known): Row =>
  (call) => {
    call.in.missing.add(UNDEFINED);
    return result(call);
  };

/** The new array holds `values`, converted. */
const madeOf = (call: Call, values: Known): Known => {
  const made = another(call);
  insert({ ...call, self: made }, values);
  return made;
};

/** These do with the elements what the ones of an array do. */
const LIKE_ARRAYS =
  "at copyWithin reverse sort forEach some every find findLast findIndex findLastIndex reduce reduceRight values keys entries toString";

export const TYPED_ARRAYS: Record<string, Row> = {
  ...Object.fromEntries(
    LIKE_ARRAYS.split(" ").map((name) => [`%TypedArray%.prototype.${name}`, ARRAYS[`Array.prototype.${name}`]!]),
  ),
  "%TypedArray%.from": (call) => madeOf(call, taken(call)),
  "%TypedArray%.of": another,
  "%TypedArray%.prototype.fill": itself,
  "%TypedArray%.prototype.filter": forEach(another),
  "%TypedArray%.prototype.map": forEach(madeOf),
  "%TypedArray%.prototype.slice": another,
  "%TypedArray%.prototype.subarray": another,
  "%TypedArray%.prototype.toReversed": another,
  "%TypedArray%.prototype.toSorted": sort(another),
  "%TypedArray%.prototype.with": another,
  "ArrayBuffer.prototype.slice": another,
  "ArrayBuffer.prototype.resize": shortened(() => UNDEFINED),
  "ArrayBuffer.prototype.transfer": shortened(another),
  "ArrayBuffer.prototype.transferToFixedLength": shortened(another),
  "SharedArrayBuffer.prototype.slice": another,
};
