// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) Errors: the stack, or in brackets the name and message of one without a stack. */
import { hasOwn, isInstance } from "./built-ins.js";
import { classPrefix } from "./class-name.js";
import { shownKeys } from "./inspect.js";
import { KINDS, standsAlone } from "./printer.js";

/** `text`, which starts with the error's `own` name, with the name of its class. */
function withClassName(text: string, own: string, name: string | null, tag: string): string {
  if (name !== null && !(own.endsWith("Error") && text.startsWith(own))) return text;
  const prefix = classPrefix(name, tag, own).slice(0, -1);
  return (prefix.includes(own) ? prefix : `${prefix} [${own}]`) + text.slice(own.length);
}

KINDS.push(({ printer, value, name, tag, shape }) => {
  if (!isInstance(value, Error)) return false;
  const error = value as Error;
  const { stack, message } = error;
  let text = typeof stack === "string" && stack !== "" ? stack : Error.prototype.toString.call(error);
  // A property that the text says already is not written again.
  const says = (key: PropertyKey): boolean => {
    if (key !== "message" && key !== "name") return key === "stack";
    const said: unknown = error[key];
    return typeof said !== "string" || text.includes(said);
  };
  const keys = shownKeys(error, false).filter((key) => !says(key));
  for (const key of ["cause", "errors"]) if (hasOwn.call(error, key) && !keys.includes(key)) keys.push(key);
  shape.keys = keys;
  text = withClassName(text, error.name === undefined ? "Error" : String(error.name), name, tag);
  const messageEnd = typeof message === "string" ? text.indexOf(message) + message.length : 0;
  if (text.indexOf("\n    at", messageEnd) < 0) text = `[${text}]`;
  return standsAlone(shape, text.replaceAll("\n", `\n${" ".repeat(printer.indentation)}`));
});
