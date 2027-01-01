// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Checks what a package's functions return against its type definitions, as `types.mjs` describes them: a description
// is `null` for anything, the name of a `typeof`, or an object with one of the keys below.
import { fail, text } from "./checks.js";
import { beginFile, fileName, register, returned } from "./registry.ts";

const hasProperties = (value, properties, optional) =>
  value !== null &&
  value !== undefined &&
  Object.keys(properties).every((key) =>
    value[key] === undefined && optional.includes(key) ? true : fits(value[key], properties[key]),
  );

function fits(value, type) {
  if (type === null) return true;
  if (typeof type === "string") return typeof value === type;
  if ("is" in type) return value === type.is;
  if (type.oneOf) return type.oneOf.some((part) => fits(value, part));
  if (type.allOf) return type.allOf.every((part) => fits(value, part));
  if (type.array !== undefined) return Array.isArray(value) && value.every((item) => fits(item, type.array));
  if (type.tuple) return Array.isArray(value) && type.tuple.every((part, index) => fits(value[index], part));
  return hasProperties(value, type.properties, type.optional);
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

/** The function itself, with a note of each call that fits its definition. */
export function returns(name, original, signatures) {
  if (typeof original !== "function") return original;
  const notes = returned.get(name) ?? { calls: 0, wrong: undefined };
  returned.set(name, notes);
  return new Proxy(original, {
    apply(target, self, args) {
      const fitting = signatures.filter((signature) => takes(signature, args));
      const value = Reflect.apply(target, self, args);
      if (fitting.length === 0) return value;
      notes.calls++;
      if (notes.wrong === undefined && !fitting.some((signature) => fits(value, signature.returns)))
        notes.wrong = name + "(" + args.map(text).join(", ") + ") returned " + text(value);
      return value;
    },
  });
}

/** One test for each function. It comes after all others, because they make the calls, and without their hooks. */
export function registerReturns(title) {
  beginFile(fileName());
  for (const [name, notes] of returned)
    register(title + name, () => {
      if (notes.calls === 0) fail("no test calls it as its definition says");
      if (notes.wrong !== undefined) fail(notes.wrong);
    });
}
