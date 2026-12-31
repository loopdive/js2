// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9765) What the functions of typed arrays and of buffers give, store and call, where those of arrays do otherwise.
import { join, type Known, objectsOf, only, openPart, UNDEFINED } from "../known.js";
import { SYMBOL } from "../objects.js";
import { elementsForFrom, forEach, sort } from "./arrays.js";
import { BUFFERS_AND_VIEWS } from "./buffers-and-views.js";
import { type Call, first, insert, itself, type Row } from "./calls.js";

/** A new typed array or buffer for each constructor of one, or its prototype, that the `makers` are or inherit from. */
function madeBy(makers: Known, { at, in: builtIns }: Call): Known {
  const paths = objectsOf(makers).flatMap((maker) => [...maker.chain()].map(({ origin }) => origin.at));
  const names = paths.map((path) => (typeof path === "string" ? path.replace(/\.prototype$/, "") : ""));
  return only(...names.filter((name) => Object.hasOwn(BUFFERS_AND_VIEWS, name)).map((name) => builtIns.make(name, at)));
}

/** One of the kind that the function runs on. */
const ofSameKind = (call: Call): Known => join(madeBy(call.self, call), openPart(call.self));

/** One that the constructor of the object makes, or the one that this names under `Symbol.species`. */
function another(call: Call): Known {
  const { machine } = call.in;
  const objects = objectsOf(call.self);
  const makers = machine.read(only(...objects), "constructor", call.at);
  const named = machine.stored(only(...objectsOf(makers)), SYMBOL, call.at);
  // The language has more under symbols than a species, so only what the file stored can be an unknown one.
  const stored = [
    ...objects.map((object) => object.added("constructor")),
    ...objectsOf(makers).map((maker) => maker.added(SYMBOL)),
  ];
  return join(ofSameKind(call), madeBy(makers, call), madeBy(named, call), openPart(join(...stored)));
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

/** (#10028) Puts the elements of an array, or of an object like one, into the typed array. */
function copyInto(call: Call): Known {
  const { machine } = call.in;
  machine.read(first(call), "length", call.at);
  insert(call, machine.elements(first(call), call.at));
  return UNDEFINED;
}

export const TYPED_ARRAYS: Record<string, Row> = {
  "%TypedArray%.from": (call) => madeOf(call, elementsForFrom(call)),
  "%TypedArray%.of": another,
  "%TypedArray%.prototype.fill": itself,
  "%TypedArray%.prototype.filter": forEach(another),
  "%TypedArray%.prototype.map": forEach(madeOf),
  "%TypedArray%.prototype.set": copyInto,
  "%TypedArray%.prototype.slice": another,
  "%TypedArray%.prototype.subarray": another,
  "%TypedArray%.prototype.toReversed": ofSameKind,
  "%TypedArray%.prototype.toSorted": sort(ofSameKind),
  "%TypedArray%.prototype.with": ofSameKind,
  "ArrayBuffer.prototype.slice": another,
  "ArrayBuffer.prototype.resize": shortened(() => UNDEFINED),
  "ArrayBuffer.prototype.transfer": shortened(ofSameKind),
  "ArrayBuffer.prototype.transferToFixedLength": shortened(ofSameKind),
  "SharedArrayBuffer.prototype.slice": another,
};
