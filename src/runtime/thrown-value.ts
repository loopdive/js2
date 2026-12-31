// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values a compiled program throws, as JavaScript sees them. */
import { unshownText } from "./console-output.js";
import { ES5_ERROR_CONSTRUCTORS } from "./contracts/realm-error-family.js";
import { reportedText } from "../shared/contracts/native-output.js";
import { THROWN_SLOT, THROWN_VALUE_EXPORTS } from "../shared/contracts/thrown-value-abi.js";

type Exports = Record<string, any>;

/** A new error of the built-in class `name` names; under any other name an `Error` that has it. */
export function hostError(name: string, message?: string): Error {
  let error: Error;
  if (name === "AggregateError" && typeof AggregateError === "function") error = new AggregateError([], message);
  else {
    const isBuiltIn = (ES5_ERROR_CONSTRUCTORS as readonly string[]).includes(name);
    error = new (isBuiltIn ? (globalThis as Exports)[name] : Error)(message);
  }
  if (error.name !== name) Object.defineProperty(error, "name", { value: name, configurable: true, writable: true });
  return error;
}

/**
 * (#9181) `payload`, which a module of the IR path threw, from the module's own answers: an error with its name and
 * message, a string as itself. Without a reader it is the error that the module's output reports, or `undefined`.
 */
export function readThrownValue(payload: unknown, exports: Exports): unknown {
  const open = exports[THROWN_VALUE_EXPORTS.kind];
  const unit = exports[THROWN_VALUE_EXPORTS.unit];
  if (typeof open !== "function" || typeof unit !== "function") return reportedError(exports);
  const read = (slot: number): string | undefined => {
    const length = open(payload, slot) as number;
    if (length < 0) return undefined;
    const read = exports.__js2b_exception_text;
    if (typeof read === "function") return read(0, length);
    let text = "";
    for (let index = 0; index < length; index++) text += String.fromCharCode(unit(index));
    return text;
  };
  try {
    const text = read(THROWN_SLOT.text);
    if (text !== undefined) return text;
    const name = read(THROWN_SLOT.name);
    const message = read(THROWN_SLOT.message);
    if (name !== undefined || message !== undefined) return hostError(name ?? "Error", message);
  } catch {
    // A getter of the value threw.
  }
  return new Error("The program threw a value that JavaScript cannot read");
}

/** What the module reports of the trap `error`, which its code ran into on purpose. */
export const trapReason = (error: unknown, exports: Exports): Error | undefined =>
  error instanceof WebAssembly.RuntimeError ? reportedError(exports) : undefined;

/** `ValueError: what is wrong` as an error with that name and message. */
function reportedError(exports: Exports): Error | undefined {
  const report = reportedText(unshownText(exports))?.error;
  if (report === undefined) return undefined;
  const [name, ...message] = report.split(": ");
  return hostError(name!, message.join(": "));
}
