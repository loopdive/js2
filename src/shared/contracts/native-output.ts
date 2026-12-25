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

function textOf(unitAt: NumberFunction, length: number): string {
  let text = "";
  for (let index = 0; index < length; index++) text += String.fromCharCode(unitAt(index) & 0xffff);
  return text;
}

/** Everything the module printed. A module without a text sink of its own printed nothing here. */
export function printedText(exports: Exports | undefined): string {
  const prepare = numberFunction(exports, "__stdout_prepare");
  const unitAt = numberFunction(exports, "__stdout_char");
  if (!prepare || !unitAt) return "";
  let length = 0;
  try {
    length = prepare() | 0;
  } catch {
    return "";
  }
  return textOf(unitAt, length);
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

/** The thrown value's `name` and its constructor's, those that are strings; none where a getter throws. */
export function thrownKinds(exports: Exports | undefined, payload: unknown): string[] {
  const kindLength = numberFunction(exports, "__exn_render_kind");
  const unitAt = numberFunction(exports, "__exn_render_char");
  if (!kindLength || !unitAt) return [];
  const kinds: string[] = [];
  try {
    for (const slot of [0, 1]) {
      const length = kindLength(payload, slot);
      if (length >= 0 && length <= LONGEST_THROWN_TEXT) kinds.push(textOf(unitAt, length));
    }
  } catch {
    return [];
  }
  return kinds;
}
