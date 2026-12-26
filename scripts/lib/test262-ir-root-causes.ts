// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9509 — the cause of a failing row of the IR path, in words for the public report. The path says itself what it does
 * not support, so the cause is read from the row's error and needs no list of patterns to maintain:
 *   - what a program asked for and the path does not support, at compile time or where the program reached it;
 *   - a program that ran and gave a wrong answer: an exception by its text, a failed assertion by the part of test262
 *     it belongs to, because its text only spells the values of that one test.
 */
import { nonPassReason } from "./test262-nonpass-reasons.ts";

export interface FailedRow {
  readonly file: string;
  readonly status: string;
  readonly error?: string;
}

export interface RootCause {
  /** Equal for equal causes. */
  readonly id: string;
  readonly label: string;
}

const ABORT = /^aborted in unlowerable unit \S+: /;
const UNMODELLED = /^the realm does not model (.*)$/;
/** Messages that differ only in a value of one test, and what they have in common. */
const FAMILIES: readonly (readonly [RegExp, string])[] = [
  [/^RangeError: the calendar \S+ is not supported/, "Not supported yet: calendars of Temporal other than iso8601"],
  [
    /^RangeError: \S+ is not an available time zone/,
    "Not supported yet: time zones of Temporal other than UTC and offsets",
  ],
];
/** The stages of the compiler that open a refusal's text. */
const STAGE = /^(?:ir\/[\w-]+|codegen|frontend): /;

/** `test/built-ins/Array/from/x.js` → `built-ins/Array`; `staging` and `annexB` have one more level. */
function areaOf(file: string): string {
  const folders = file
    .replace(/^test\//, "")
    .split("/")
    .slice(0, -1);
  return folders.slice(0, /^(?:staging|annexB)$/.test(folders[0] ?? "") ? 3 : 2).join("/");
}

function labelOf({ file, status, error }: FailedRow): string {
  const reason = nonPassReason(error);
  const family = FAMILIES.find(([pattern]) => pattern.test(reason))?.[1];
  if (family) return family;
  if (status === "compile_timeout") return "Compiling takes longer than the time limit";
  if (status === "compile_error") return `Does not compile yet: ${reason.replace(STAGE, "")}`;
  if (ABORT.test(reason)) return `Not supported yet: ${reason.replace(ABORT, "").replace(STAGE, "")}`;
  const builtin = UNMODELLED.exec(reason)?.[1];
  if (builtin) return `Not supported yet: the built-in object ${builtin}`;
  if (reason.startsWith("Test262Error")) return `Wrong result in ${areaOf(file)}`;
  return `${reason} (in ${areaOf(file)})`;
}

export function irRootCause(row: FailedRow): RootCause {
  const label = labelOf(row);
  return { id: label, label };
}
