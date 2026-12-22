// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7697, #8400, #8572) The contract each of the realm's global functions of a string
 * (`shared/contracts/realm-string-functions.ts`) calls, from a source-bound direct call (`ir/realm/realm-static-call.ts`)
 * and from a call through its value (`heldStringFunction`): `parseInt` / `parseFloat` (§19.2.5, §19.2.4) answer a
 * number, Annex B's `escape` / `unescape` (§B.2.1) and the URI functions (§19.2.6) a string.
 */
import {
  HELD_STRING_FUNCTION_NAMES,
  type RealmStringFunctionName,
} from "../../shared/contracts/realm-string-functions.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";

export const REALM_STRING_FUNCTIONS = {
  parseInt: "js.object.parse-int",
  parseFloat: "js.object.parse-float",
  escape: "js.object.escape",
  unescape: "js.object.unescape",
  encodeURI: "js.object.encode-uri",
  encodeURIComponent: "js.object.encode-uri-component",
  decodeURI: "js.object.decode-uri",
  decodeURIComponent: "js.object.decode-uri-component",
} as const satisfies Record<RealmStringFunctionName, OrdinaryObjectRuntimeFeature>;

/** The contracts of the functions the realm holds as values. */
export const HELD_STRING_FUNCTION_CONTRACTS: ReadonlySet<string> = new Set(
  HELD_STRING_FUNCTION_NAMES.map((name) => REALM_STRING_FUNCTIONS[name]),
);
