// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9765) What the constructors of buffers and of the views on them make. An element of a typed array has one type for
// good.
import { INT32, isNullish, keep, NUMBER, only, type Known, type Type } from "../known.js";
import { argument } from "../objects.js";
import { type Call, first, insert, listedIn } from "./calls.js";
import type { Constructor } from "./constructors.js";

const BIGINT = only("bigint");

const ELEMENTS: Readonly<Record<string, Known>> = {
  Int8Array: INT32,
  Uint8Array: INT32,
  Uint8ClampedArray: INT32,
  Int16Array: INT32,
  Uint16Array: INT32,
  Int32Array: INT32,
  Uint32Array: NUMBER,
  Float16Array: NUMBER,
  Float32Array: NUMBER,
  Float64Array: NUMBER,
  BigInt64Array: BIGINT,
  BigUint64Array: BIGINT,
};

/** Whether the constructor `name` makes typed arrays. */
export const holdsNumbers = (name: string): boolean => Object.hasOwn(ELEMENTS, name);

const BUFFERS = ["ArrayBuffer", "SharedArrayBuffer"] as const;

export const isBuffer = (type: Type): boolean =>
  typeof type !== "string" && BUFFERS.some((name) => type.inheritsFrom(`${name}.prototype`));

/** The view is on the buffer that it gets, or on a new one. */
const keepBuffer = (call: Call): void => call.in.buffers.add(keep(first(call), isBuffer));

/** A typed array is made of a length, a buffer, or something with elements. */
const typedArray = (name: string, element: Known): Constructor => ({
  makes: name,
  isIterable: true,
  element,
  fill: (call) => {
    keepBuffer(call);
    const given = keep(first(call), (type) => !isNullish(type) && !isBuffer(type));
    call.in.machine.convert(listedIn(call, given), "store in a typed array", call.at);
    insert(call, element);
  },
});

const buffer = (name: string): Constructor => ({
  makes: name,
  isOneForAll: true,
  fill: ({ args, at, in: { machine } }) => machine.read(argument(args, 1), "maxByteLength", at),
});

export const BUFFERS_AND_VIEWS: Readonly<Record<string, Constructor>> = {
  ...Object.fromEntries(BUFFERS.map((name) => [name, buffer(name)])),
  ...Object.fromEntries(Object.entries(ELEMENTS).map(([name, element]) => [name, typedArray(name, element)])),
  DataView: { makes: "DataView", isOneForAll: true, fill: keepBuffer },
};
