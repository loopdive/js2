// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Checks what a package's functions return against its type definitions, as `types.mjs` describes them: a description
// is `null` for anything, the name of a `typeof`, or an object with one of the keys below.
import { fail, text } from "./checks.js";
import { beginFile, register, returned } from "./registry.ts";

const hasProperties = (value, { properties, optional }) =>
  Object(value) === value &&
  Object.keys(properties).every((key) =>
    value[key] === undefined && optional.includes(key) ? true : fits(value[key], properties[key]),
  );

const isTuple = (value, { tuple, least, most }) =>
  Array.isArray(value) &&
  value.length >= least &&
  (most === null || value.length <= most) &&
  tuple.every((part, index) => index >= value.length || fits(value[index], part));

function fits(value, type) {
  if (type === null) return true;
  if (typeof type === "string") return typeof value === type;
  if ("is" in type) return value === type.is;
  if (type.oneOf) return type.oneOf.some((part) => fits(value, part));
  if (type.allOf) return type.allOf.every((part) => fits(value, part));
  if (type.instanceOf) return Object.prototype.toString.call(value) === `[object ${type.instanceOf}]`;
  if (type.tuple) return isTuple(value, type);
  if (type.properties) return hasProperties(value, type);
  return Array.isArray(value) && value.every((item) => fits(item, type.array));
}

/** Do these arguments fit the signature? One that is called in another way promises nothing. */
const takes = ({ parameters, required, rest }, args) =>
  args.length >= required &&
  (rest !== undefined || args.length <= parameters.length) &&
  args.every((value, index) =>
    index < parameters.length
      ? (value === undefined && index >= required) || fits(value, parameters[index])
      : fits(value, rest),
  );

/** The function itself, with a note of each call that fits its definition: the first signature that fits is meant. */
export function returns(name, original, signatures) {
  if (typeof original !== "function") return original;
  const notes = returned.get(name) ?? { calls: 0, wrong: undefined };
  returned.set(name, notes);
  return new Proxy(original, {
    apply(target, self, args) {
      const signature = signatures.find((candidate) => takes(candidate, args));
      const value = Reflect.apply(target, self, args);
      if (signature === undefined) return value;
      notes.calls++;
      if (notes.wrong === undefined && !fits(value, signature.returns))
        notes.wrong = name + "(" + args.map(text).join(", ") + ") returned " + text(value);
      return value;
    },
  });
}

/** What a CommonJS module exports, with its functions checked: those on it, and itself where it is one. */
export function checkedModule(label, real, { "": whole, ...signatures }) {
  const checked = whole ? returns(label, real, whole) : real;
  const members = {};
  for (const name of Object.keys(signatures))
    if (typeof real[name] === "function") members[name] = returns(label + " " + name, real[name], signatures[name]);
  if (Object.keys(members).length === 0) return checked;
  return new Proxy(checked, {
    get: (target, name) => (Object.hasOwn(members, name) ? members[name] : Reflect.get(target, name)),
  });
}

/** One test for each function, as tests of `file`. They come after all others, because those make the calls. */
export function registerReturns(file) {
  beginFile(file);
  for (const [name, notes] of returned)
    register(name, () => {
      if (notes.calls === 0) fail("no test calls it as its definition says");
      if (notes.wrong !== undefined) fail(notes.wrong);
    });
}
