// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a host reads out of a finished host-free module: the text it printed, and the text and the error kinds of a value
 * it threw. The module's strings are WasmGC arrays, which a host cannot index, so it hands them out by code unit.
 *
 * This file imports nothing, so the test262 scripts load it as it stands.
 */
type Exports = Readonly<Record<string, unknown>>;
type NumberFunction = (...operands: unknown[]) => number;

const LONGEST_THROWN_TEXT = 65536;

function numberFunction(exports: Exports | undefined, name: string): NumberFunction | undefined {
  const value = exports?.[name];
  return typeof value === "function" ? (value as NumberFunction) : undefined;
}

function textOf(unitAt: NumberFunction, length: number, from = 0): string {
  let text = "";
  for (let index = from; index < length; index++) text += String.fromCharCode(unitAt(index) & 0xffff);
  return text;
}

/** Answers the length of the text so far. The host calls it before it asks for the text. */
export const PREPARE_OUTPUT = "__stdout_prepare";

/** Everything the module printed, or what follows the first `from` code units of it. A module without a text sink of its own printed nothing here. */
export function printedText(exports: Exports | undefined, from = 0): string {
  const prepare = numberFunction(exports, PREPARE_OUTPUT);
  const unitAt = numberFunction(exports, "__stdout_char");
  if (!prepare || !unitAt) return "";
  let length = 0;
  try {
    length = prepare() | 0;
  } catch {
    return "";
  }
  if (from >= length) return "";
  const read = exports?.__js2b_stdout_text;
  if (typeof read === "function" && from >= 0) return read(from, length - from);
  return textOf(unitAt, length, from);
}

/**
 * Ends the output of a program that an exception ended and whose host cannot read thrown values. Before it stands the
 * text of what was raised, behind it the length of that text.
 */
export const RAISED_MARK = "\0";

export interface ReportedText {
  readonly output: string;
  /** What ended the program, as the last line of Python's own report. */
  readonly error: string;
}

/** What a printed text says of the exception that ended the program, if it says anything. */
export function reportedText(text: string): ReportedText | undefined {
  const end = text.lastIndexOf(RAISED_MARK);
  const length = text.slice(end + RAISED_MARK.length);
  if (end < 0 || !/^\d+$/.test(length)) return undefined;
  const start = end - Number(length);
  return { output: text.slice(0, start), error: text.slice(start, end) };
}

/** The thrown value as the module's own `String(x)` spells it; null: the module cannot, or the text is empty. */
export function thrownText(exports: Exports | undefined, payload: unknown): string | null {
  const prepare = numberFunction(exports, "__exn_render_prepare");
  const unitAt = numberFunction(exports, "__exn_render_char");
  if (!prepare || !unitAt) return null;
  try {
    const length = prepare(payload);
    return length > 0 && length <= LONGEST_THROWN_TEXT ? textOf(unitAt, length) : null;
  } catch {
    return null;
  }
}

/** The texts of these slots of `__exn_render_kind`; `undefined` without that export or where reading one threw. */
function thrownSlots(
  exports: Exports | undefined,
  payload: unknown,
  slots: readonly number[],
): readonly (string | undefined)[] | undefined {
  const kindLength = numberFunction(exports, "__exn_render_kind");
  const unitAt = numberFunction(exports, "__exn_render_char");
  if (!kindLength || !unitAt) return undefined;
  try {
    return slots.map((slot) => {
      const length = kindLength(payload, slot);
      return length >= 0 && length <= LONGEST_THROWN_TEXT ? textOf(unitAt, length) : undefined;
    });
  } catch {
    return undefined;
  }
}

/** The thrown value's `name` and its constructor's, those that are strings; none where a getter throws. */
export const thrownKinds = (exports: Exports | undefined, payload: unknown): string[] =>
  thrownSlots(exports, payload, [0, 1])?.filter((text) => text !== undefined) ?? [];

/**
 * (#9346) `Name: message`, or the thrown string, from a module of the IR path, which has no `__exn_render_prepare`.
 * (#9509) An error without a `name` is called by its constructor's: test262's `Test262Error` has only that one.
 */
export function irThrownText(exports: Exports | undefined, payload: unknown): string | null {
  if (exports?.__exn_render_prepare) return null;
  const [text, ownName, message, constructorName] = thrownSlots(exports, payload, [3, 0, 2, 1]) ?? [];
  const name = ownName ?? constructorName;
  if (text !== undefined || (name === undefined && message === undefined)) return text ?? null;
  return `${name ?? "Error"}${message ? `: ${message}` : ""}`;
}
