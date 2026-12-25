// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The rows of the contracts that make one string of another: its case, and its ends without white space. */
import { buildStringTrimDefinition } from "../../../runtime/wasmgc/values/string-trim-body.js";
import {
  skipLeadingWhitespace,
  skipTrailingWhitespace,
  trimStringBounds,
} from "../../../runtime/wasmgc/values/string-whitespace.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";

const EXTERNREF = { kind: "externref" } as const;
const SIGNATURE = { params: [EXTERNREF], results: [EXTERNREF] };

/** Adapt the realm's external carrier to the Unicode mapper's native string reference. */
const stringCaseRow: NativeSourceObjectRow = {
  signature: SIGNATURE,
  body: ({ kernel }, tx, _helpers, [fn]) => ({
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: stringLayout(tx, kernel).anyStrTypeIdx },
      { op: "call", funcIdx: fn! },
      { op: "value.from_object" },
    ],
  }),
};
/** (#8697) §22.1.3.32 TrimString of the ends `narrow` moves. */
const stringTrimRow = (narrow: typeof trimStringBounds): NativeSourceObjectRow => ({
  signature: SIGNATURE,
  body: ({ kernel, flatten }, tx) =>
    buildStringTrimDefinition(stringLayout(tx, kernel), flatten.flatten.handle, narrow),
});

type StringFeature = "string-to-upper" | "string-to-lower" | "string-trim" | "string-trim-start" | "string-trim-end";

export const STRING_ROWS: Readonly<Record<`js.object.${StringFeature}`, NativeSourceObjectRow>> = {
  "js.object.string-to-upper": stringCaseRow,
  "js.object.string-to-lower": stringCaseRow,
  "js.object.string-trim": stringTrimRow(trimStringBounds),
  "js.object.string-trim-start": stringTrimRow(skipLeadingWhitespace),
  "js.object.string-trim-end": stringTrimRow(skipTrailingWhitespace),
};
