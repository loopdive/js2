// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The source objects' rows that read the code units of one flat string ({@link FLAT_TEXT_ROWS}): the global functions
 * over a text (§19.2, §B.2.1), Number's shortest exponential notation and its grouped digits.
 */
import { buildEscapeDefinition, buildUnescapeDefinition } from "../../../runtime/wasmgc/values/escape-bodies.js";
import { buildNumberLocaleTextBody } from "../../../runtime/wasmgc/values/number-locale-text-body.js";
import { buildNumberShortestExponentialBody } from "../../../runtime/wasmgc/values/number-shortest-exponential-body.js";
import {
  buildParseFloatDefinition,
  buildParseIntDefinition,
} from "../../../runtime/wasmgc/values/parse-number-bodies.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import { buildStringNormalizeDefinition } from "../../../runtime/wasmgc/values/string-normalize-body.js";
import type { StringScanBindings, StringScanDefinition } from "../../../runtime/wasmgc/values/string-scan.js";
import {
  buildUriDecodeDefinition,
  buildUriEncodeDefinition,
  URI_MALFORMED,
} from "../../../runtime/wasmgc/values/uri-bodies.js";
import { IS_NORMALIZED, NORMALIZED } from "../../../stdlib/unicode/normalization.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { stringLayout } from "./native-builtin-function-requests.js";
import { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import { decimalScale } from "./native-decimal-binary64.js";
import { libraryHelper, libraryTables } from "./native-library-rows.js";
import { realmErrorThrow } from "./native-realm-error-throw.js";
import type { NativeSourceObjectDependencies, NativeSourceObjectRow } from "./native-source-objects.js";

const I32 = { kind: "i32" } as const;
const EXTERNREF = { kind: "externref" } as const;
const F64 = { kind: "f64" } as const;

/** (#7697, #8400) A string body's string: param 0, which the IR has already converted (ToString). */
function flatStringBindings({ kernel, flatten }: NativeSourceObjectDependencies, tx: PhysicalModuleReservations) {
  const layout = stringLayout(tx, kernel);
  const flat = flattenStringParam(layout.anyStrTypeIdx, flatten.flatten.handle);
  return {
    nativeStrTypeIdx: layout.nativeStrTypeIdx,
    nativeStrDataTypeIdx: layout.nativeStrDataTypeIdx,
    flatString: () => flat,
  };
}

/** (#8572) A URI function's row: Encode or Decode (`build`) of param 0, `component` or not. */
const uriRow = (build: typeof buildUriEncodeDefinition, component: boolean): NativeSourceObjectRow => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  literals: [URI_MALFORMED, "URIError"],
  body: (dependencies, tx) => {
    const { kernel } = dependencies;
    const malformed = realmErrorThrow("URIError")(nativeBuiltinFunctionOperands(tx, kernel), kernel);
    return build({
      ...flatStringBindings(dependencies, tx),
      params: 1,
      keepsReserved: () => [{ op: "i32.const", value: component ? 0 : 1 }],
      malformed: () => malformed(URI_MALFORMED),
    });
  },
});

/** A row that rewrites the primitive string it is given code unit by code unit (`string-scan.ts`). */
const rewriteRow = (build: (bindings: StringScanBindings) => StringScanDefinition): NativeSourceObjectRow => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  body: (dependencies, tx) => build(flatStringBindings(dependencies, tx)),
});

export const FLAT_TEXT_ROWS: Readonly<
  Record<
    | "js.object.parse-int"
    | "js.object.parse-float"
    | "js.object.escape"
    | "js.object.unescape"
    | "js.object.string-normalize"
    | "js.object.encode-uri"
    | "js.object.encode-uri-component"
    | "js.object.decode-uri"
    | "js.object.decode-uri-component"
    | "js.object.number-exponential-shortest"
    | "js.object.number-locale-text",
    NativeSourceObjectRow
  >
> = {
  "js.object.parse-int": {
    signature: { params: [EXTERNREF, F64], results: [F64] },
    body: (dependencies, tx) =>
      buildParseIntDefinition({
        ...flatStringBindings(dependencies, tx),
        decimalFromSpan: dependencies.scanner.decimal.functions.fromSpan.handle,
      }),
  },
  "js.object.parse-float": {
    signature: { params: [EXTERNREF], results: [F64] },
    body: (dependencies, tx) =>
      buildParseFloatDefinition({
        ...flatStringBindings(dependencies, tx),
        scale: decimalScale(dependencies.scanner.decimal),
      }),
  },
  // (#8400) Annex B escape / unescape of a string the IR has already converted (ToString).
  "js.object.escape": rewriteRow(buildEscapeDefinition),
  "js.object.unescape": rewriteRow(buildUnescapeDefinition),
  // (#9723) A string in the normalization form of a number (`NORMALIZATION_FORMS`).
  "js.object.string-normalize": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    literals: libraryTables(NORMALIZED),
    own: [libraryHelper(IS_NORMALIZED), libraryHelper(NORMALIZED)],
    body: (dependencies, tx, _records, [isNormalized, normalized]) =>
      buildStringNormalizeDefinition(flatStringBindings(dependencies, tx), isNormalized!, normalized!),
  },
  "js.object.encode-uri": uriRow(buildUriEncodeDefinition, false),
  "js.object.encode-uri-component": uriRow(buildUriEncodeDefinition, true),
  "js.object.decode-uri": uriRow(buildUriDecodeDefinition, false),
  "js.object.decode-uri-component": uriRow(buildUriDecodeDefinition, true),
  // (#8803) toExponential() without fractionDigits: ToString's shortest digits in exponential notation.
  "js.object.number-exponential-shortest": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: (dependencies, tx) => buildNumberShortestExponentialBody(flatStringBindings(dependencies, tx)),
  },
  // (#9242) toLocaleString(): ToString's digits rounded to three fraction digits and grouped.
  "js.object.number-locale-text": {
    signature: { params: [EXTERNREF, F64], results: [EXTERNREF] },
    body: (dependencies, tx) => buildNumberLocaleTextBody(flatStringBindings(dependencies, tx)),
  },
};
