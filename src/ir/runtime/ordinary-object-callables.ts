// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { perArrayLiteral } from "../../shared/contracts/array-literals.js";
import { ASCII_TOKEN_REGION_BITMAP, ASCII_TOKEN_REGION_PARAMETERS } from "../../shared/contracts/ascii-token-region.js";
import { ASCII_WORD_ENTRY_BITMAP, ASCII_WORD_ENTRY_PARAMETERS } from "../../shared/contracts/ascii-word-entry.js";
import { DATE_UTC_DEFAULTS } from "../../shared/contracts/date-utc.js";
import { perSystemContract, systemContract } from "../../shared/contracts/system-calls.js";
import { scopeScanGuardParameters } from "../../shared/contracts/scope-scan-guard.js";
import {
  FRESH_RECORD_OPERANDS,
  SHARED_RECORD_INITIALIZER,
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../shared/contracts/ordinary-record-layout.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { IrType } from "../core/types.js";
import type { IrRuntimeCallableDeclaration } from "./callable-declarations.js";
import {
  RUNTIME_BACKENDS,
  ORDINARY_OBJECT_RUNTIME_FEATURES,
  ORDINARY_OBJECT_RUNTIME_PROVIDER_IDS,
  type OrdinaryObjectRuntimeFeature,
  type RuntimeFeature,
  type RuntimeProviderDefinition,
} from "./contracts/manifest.js";
import { canonicalProviderMismatch } from "./canonical-provider-mismatch.js";
import type { RuntimeManifestPolicy } from "../../runtime/contracts/provider-policy.js";

const EXTERNAL: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "externref" }) });
const FLAGS: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "f64" }) });
const BOOLEAN: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32", boolean: true }) });
const STRING: IrType = Object.freeze({ kind: "string" });
const I32: IrType = Object.freeze({ kind: "val", val: Object.freeze({ kind: "i32" }) });

function declaration(
  feature: OrdinaryObjectRuntimeFeature,
  params: readonly IrType[],
  results: readonly IrType[],
): IrRuntimeCallableDeclaration {
  return Object.freeze({
    feature,
    ref: irIntrinsicFuncRef(feature),
    params: Object.freeze(params),
    results: Object.freeze(results),
  });
}

/**
 * Ordinary property semantics, separate from fixed-field object.new/get/set.
 * Keys are already canonical String/Symbol PropertyKeys. Get retains its
 * original receiver independently of the prototype-walk cursor.
 *
 * Descriptor words use the existing exact integer f64 encoding: W/E/C values
 * in bits 0..2, their presence in 3..5, value presence in 7, getter/setter
 * presence in 8/9. Accessor operations require explicit half-presence bits;
 * zero must never inherit the historical "both specified" fallback. The
 * attributes-only operation preserves the existing property's kind and value.
 * These declarations do not grant physical provider or receiver authority.
 */
const DECLARATIONS: Readonly<Record<OrdinaryObjectRuntimeFeature, IrRuntimeCallableDeclaration>> = Object.freeze({
  "js.object.create-default": declaration("js.object.create-default", [], [EXTERNAL]),
  "js.object.create-arguments": declaration("js.object.create-arguments", [EXTERNAL, EXTERNAL, BOOLEAN], [EXTERNAL]),
  "js.object.bind-argument": declaration("js.object.bind-argument", [EXTERNAL, EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#8162) One export of a module namespace object being made: its key and the getter that reads its binding.
  "js.object.bind-export": declaration("js.object.bind-export", [EXTERNAL, EXTERNAL, EXTERNAL], []),
  "js.object.is-export": declaration("js.object.is-export", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.read-parameter": declaration("js.object.read-parameter", [EXTERNAL], [EXTERNAL]),
  "js.object.write-parameter": declaration("js.object.write-parameter", [EXTERNAL, EXTERNAL], []),
  "js.object.create-null": declaration("js.object.create-null", [], [EXTERNAL]),
  "js.object.create-with-prototype": declaration("js.object.create-with-prototype", [EXTERNAL], [EXTERNAL]),
  "js.object.define-data": declaration("js.object.define-data", [EXTERNAL, EXTERNAL, EXTERNAL, FLAGS], []),
  "js.object.define-accessor": declaration(
    "js.object.define-accessor",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, FLAGS],
    [],
  ),
  "js.object.define-attributes": declaration("js.object.define-attributes", [EXTERNAL, EXTERNAL, FLAGS], []),
  // (#7934) The realm's interned well-known Symbol of an id (`WELL_KNOWN_SYMBOL_IDS`).
  "js.object.well-known-symbol": declaration("js.object.well-known-symbol", [I32], [EXTERNAL]),
  "js.object.get": declaration("js.object.get", [EXTERNAL, EXTERNAL, EXTERNAL], [EXTERNAL]),
  // Diagnostic lookup. Never invokes a getter or proxy trap.
  "js.object.data-property": declaration("js.object.data-property", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#8552) Get, HasProperty, Set, CreateDataProperty and Delete of ToString(index), the object being the receiver. The
  // index is an integral Number from 0 to 2^53 - 1; -0 is the key "0".
  "js.object.get-index": declaration("js.object.get-index", [EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.has-index": declaration("js.object.has-index", [EXTERNAL, FLAGS], [BOOLEAN]),
  "js.object.set-index": declaration("js.object.set-index", [EXTERNAL, FLAGS, EXTERNAL], [BOOLEAN]),
  "js.object.create-index": declaration("js.object.create-index", [EXTERNAL, FLAGS, EXTERNAL], []),
  "js.object.delete-index": declaration("js.object.delete-index", [EXTERNAL, FLAGS], [BOOLEAN]),
  "js.object.try-array-push-one": declaration("js.object.try-array-push-one", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-array-pop": declaration("js.object.try-array-pop", [EXTERNAL], [EXTERNAL]),
  "js.object.try-array-shift": declaration("js.object.try-array-shift", [EXTERNAL], [EXTERNAL]),
  "js.object.try-array-unshift-one": declaration("js.object.try-array-unshift-one", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#10025) Whether the elements of one dense array went behind the last element of another at once.
  "js.object.try-append-range": declaration(
    "js.object.try-append-range",
    [EXTERNAL, FLAGS, EXTERNAL, FLAGS, FLAGS],
    [BOOLEAN],
  ),
  // (#9074) The elements of a dense array, null for any other value, its length, -1 for any other, and the Number at a
  // place of such elements, NaN where there is none.
  "js.object.dense-elements": declaration("js.object.dense-elements", [EXTERNAL], [EXTERNAL]),
  "js.object.dense-length": declaration("js.object.dense-length", [EXTERNAL], [I32]),
  "js.object.dense-unit": declaration("js.object.dense-unit", [EXTERNAL, I32], [I32]),
  "js.object.dense-number": declaration("js.object.dense-number", [EXTERNAL, I32], [FLAGS]),
  // (#9598) The element of a dense array at an index, null for a hole, an index outside of it and any other value.
  "js.object.dense-element": declaration("js.object.dense-element", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.try-array-tail-read": declaration("js.object.try-array-tail-read", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-array-backward-mask-scan": declaration(
    "js.object.try-array-backward-mask-scan",
    [EXTERNAL, EXTERNAL, EXTERNAL, I32, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.try-scope-scan-guard": declaration(
    "js.object.try-scope-scan-guard",
    scopeScanGuardParameters(EXTERNAL, I32),
    [BOOLEAN],
  ),
  "js.object.try-element-field-read": declaration("js.object.try-element-field-read", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-read-string-prototype-data": declaration(
    "js.object.try-read-string-prototype-data",
    [EXTERNAL, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.try-cursor-slice-advance": declaration(
    "js.object.try-cursor-slice-advance",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.try-read-function-prototype-data": declaration(
    "js.object.try-read-function-prototype-data",
    [EXTERNAL, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.try-read-collection-method": declaration(
    "js.object.try-read-collection-method",
    [EXTERNAL, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.try-read-symbol-method": declaration("js.object.try-read-symbol-method", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.keep-key-hash": declaration("js.object.keep-key-hash", [EXTERNAL], [EXTERNAL]),
  // 1 for an own property of a plain object or array, 0 for none, 2 where `js.object.has-own` has to answer.
  "js.object.try-array-has-own": declaration("js.object.try-array-has-own", [EXTERNAL, EXTERNAL], [I32]),
  "js.object.try-read-own-data": declaration("js.object.try-read-own-data", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-read-fixed-data": declaration("js.object.try-read-fixed-data", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-read-array-test": declaration("js.object.try-read-array-test", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#9153) It stores the value where the receiver itself has a writable data property of the key, and says so.
  "js.object.try-write-own-data": declaration(
    "js.object.try-write-own-data",
    [EXTERNAL, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.try-copy-own-data": declaration("js.object.try-copy-own-data", [EXTERNAL, EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.try-copy-four-own-data": declaration(
    "js.object.try-copy-four-own-data",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.try-replace-data-pair": declaration(
    "js.object.try-replace-data-pair",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.key-path-unresolved": declaration(
    "js.object.key-path-unresolved",
    [EXTERNAL, EXTERNAL, EXTERNAL, I32],
    [BOOLEAN],
  ),
  "js.object.has": declaration("js.object.has", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.global-binding-object": declaration("js.object.global-binding-object", [EXTERNAL], [EXTERNAL]),
  // (#8781) The global object of the next of the realms the program makes (`realm-entry.ts`); `selector`, the constant
  // operand, counts them.
  "js.object.create-realm": declaration("js.object.create-realm", [I32], [EXTERNAL]),
  // (#7354 O4) A TypeError the realm builds, its message a native string: the dynamic-value legalization's
  // RequireObjectCoercible.
  "js.object.create-type-error": declaration("js.object.create-type-error", [EXTERNAL], [EXTERNAL]),
  // (#7350 B3e) Its RangeError twin: `Number.prototype.toString`'s radix outside 2–36.
  "js.object.create-range-error": declaration("js.object.create-range-error", [EXTERNAL], [EXTERNAL]),
  // (#7354 O3) OrdinarySet (§10.1.9.2): the original receiver beside the object whose chain it walks, as Get's.
  "js.object.set": declaration("js.object.set", [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#8860) Its operands with a primitive receiver, whose chain starts at the object.
  "js.object.set-primitive": declaration(
    "js.object.set-primitive",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  [SHARED_RECORD_INITIALIZER]: freshRecordDeclaration(SHARED_RECORD_INITIALIZER),
  [DISTINCT_RECORD_INITIALIZER]: freshRecordDeclaration(DISTINCT_RECORD_INITIALIZER),
  // (#7354 G1, #7352) Whether an object carries the realm brand `selector` (`REALM_BRAND`): [[ErrorData]]
  // (`Object.prototype.toString`'s "Error" tag) or an Array exotic object (IsArray, the "Array" tag).
  "js.object.has-brand": declaration("js.object.has-brand", [EXTERNAL, I32], [BOOLEAN]),
  "js.object.is-ordinary-carrier": declaration("js.object.is-ordinary-carrier", [EXTERNAL], [BOOLEAN]),
  "js.object.create-date": declaration("js.object.create-date", [FLAGS], [EXTERNAL]),
  "js.object.date-time": declaration("js.object.date-time", [EXTERNAL], [FLAGS]),
  "js.object.set-date-time": declaration("js.object.set-date-time", [EXTERNAL, FLAGS], [FLAGS]),
  // The clipped time of seven fields; the flag: whether the years 0 to 99 count from 1900 (MakeFullYear).
  "js.object.date-utc": declaration("js.object.date-utc", [...DATE_UTC_DEFAULTS.map(() => FLAGS), I32], [FLAGS]),
  // One field of a time value, by its position in `DATE_COMPONENTS`.
  "js.object.date-component": declaration("js.object.date-component", [FLAGS, I32], [FLAGS]),
  // (#8297) ToDateString of a time value (Date.prototype.toString's string), and Date.parse's time value of a string.
  "js.object.date-to-string": declaration("js.object.date-to-string", [FLAGS], [EXTERNAL]),
  // (#9406) The text of a time value that one of `DATE_PART_TEXTS` answers, by its position.
  "js.object.date-part-text": declaration("js.object.date-part-text", [FLAGS, I32], [EXTERNAL]),
  // (#9605) The same for `DATE_LOCALE_TEXTS`.
  "js.object.date-locale-text": declaration("js.object.date-locale-text", [FLAGS, I32], [EXTERNAL]),
  "js.object.date-parse": declaration("js.object.date-parse", [EXTERNAL], [FLAGS]),
  // (#8713) The ISO text of a valid time value.
  "js.object.date-iso-string": declaration("js.object.date-iso-string", [FLAGS], [EXTERNAL]),
  // (#7932) The buffer family. `to-index` is ToIndex of a Number (§7.1.22), the RangeError included. A view is created
  // to its buffer's end from a checked offset, then narrowed by `data-view-length`; `data-view-get` / `-set` take the
  // view, a checked index, (the value,) ToBoolean of littleEndian and the element type's position in
  // `DATA_VIEW_ELEMENTS`.
  "js.object.to-index": declaration("js.object.to-index", [FLAGS], [FLAGS]),
  "js.object.create-array-buffer": declaration("js.object.create-array-buffer", [FLAGS], [EXTERNAL]),
  "js.object.create-data-view": declaration("js.object.create-data-view", [EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.data-view-length": declaration("js.object.data-view-length", [EXTERNAL, FLAGS], []),
  "js.object.data-view-get": declaration("js.object.data-view-get", [EXTERNAL, FLAGS, BOOLEAN, I32], [FLAGS]),
  "js.object.data-view-set": declaration("js.object.data-view-set", [EXTERNAL, FLAGS, FLAGS, BOOLEAN, I32], []),
  // (#8734) The same of a BigInt, whose element type is the position in `BIGINT_ELEMENTS`.
  "js.object.data-view-get-bigint": declaration(
    "js.object.data-view-get-bigint",
    [EXTERNAL, FLAGS, BOOLEAN, I32],
    [EXTERNAL],
  ),
  "js.object.data-view-set-bigint": declaration(
    "js.object.data-view-set-bigint",
    [EXTERNAL, FLAGS, EXTERNAL, BOOLEAN, I32],
    [],
  ),
  // (#8168) DetachArrayBuffer of an object that is an ArrayBuffer.
  "js.object.buffer-slice-length": declaration("js.object.buffer-slice-length", [EXTERNAL], [FLAGS]),
  "js.object.buffer-slice-copy": declaration("js.object.buffer-slice-copy", [EXTERNAL, EXTERNAL, FLAGS, FLAGS], []),
  "js.object.detach-array-buffer": declaration("js.object.detach-array-buffer", [EXTERNAL], []),
  // (#7978) A TypedArray of a checked length and element type (its position in `realmArrayElements`), or a view on
  // a buffer from a checked offset whose window `typed-array-length` sets (NaN: to the buffer's end); `typed-array-set`
  // writes a converted Number at an index, nothing where it is out of range.
  "js.object.create-typed-array": declaration("js.object.create-typed-array", [FLAGS, I32], [EXTERNAL]),
  "js.object.create-typed-array-view": declaration(
    "js.object.create-typed-array-view",
    [EXTERNAL, FLAGS, I32],
    [EXTERNAL],
  ),
  "js.object.typed-array-length": declaration("js.object.typed-array-length", [EXTERNAL, FLAGS], []),
  "js.object.typed-array-set": declaration("js.object.typed-array-set", [EXTERNAL, FLAGS, FLAGS], []),
  // The element index the key names on the object (-1 past the elements, -2 for no TypedArray or no canonical numeric
  // key), a TypedArray's builtinTag (`[object Int8Array]`), (#8070) its [[ArrayLength]] and (#8098) its element type
  // (as `create-typed-array` takes it), [[ViewedArrayBuffer]] and the byte offset of the element at an index.
  "js.object.typed-array-key": declaration("js.object.typed-array-key", [EXTERNAL, EXTERNAL], [FLAGS]),
  "js.object.typed-array-tag": declaration("js.object.typed-array-tag", [EXTERNAL], [EXTERNAL]),
  "js.object.typed-array-count": declaration("js.object.typed-array-count", [EXTERNAL], [FLAGS]),
  "js.object.typed-array-element": declaration("js.object.typed-array-element", [EXTERNAL], [I32]),
  "js.object.typed-array-buffer": declaration("js.object.typed-array-buffer", [EXTERNAL], [EXTERNAL]),
  "js.object.typed-array-byte-offset": declaration("js.object.typed-array-byte-offset", [EXTERNAL, FLAGS], [FLAGS]),
  // (#9450) `target[targetBase + i] = source[sourceBase + i]` for each `i` from a start to an end, whose kind is one of
  // `TYPED_ARRAY_COPY_END`. Answers 0, with nothing done, for any two values where that is no copy of bytes.
  "js.object.typed-array-copy": declaration(
    "js.object.typed-array-copy",
    [EXTERNAL, EXTERNAL, FLAGS, FLAGS, FLAGS, FLAGS, I32],
    [I32],
  ),
  // (#9490) The index of the element that one of `TYPED_ARRAY_SEARCH` finds for a Number from an index on, among as many
  // elements as the array had, else -1.
  "js.object.typed-array-search": declaration(
    "js.object.typed-array-search",
    [EXTERNAL, FLAGS, FLAGS, FLAGS, I32],
    [FLAGS],
  ),
  // (#9494) The element at an index, copied to every index behind it and below an end.
  "js.object.typed-array-fill": declaration("js.object.typed-array-fill", [EXTERNAL, FLAGS, FLAGS], []),
  // (#8168) IsTypedArrayOutOfBounds: its buffer is detached.
  "js.object.typed-array-out-of-bounds": declaration("js.object.typed-array-out-of-bounds", [EXTERNAL], [BOOLEAN]),
  // The Number element at an index of a value that may be a TypedArray, NaN also where there is none, and whether the
  // write of a Number to it was one of an element.
  "js.object.typed-array-read-number": declaration("js.object.typed-array-read-number", [EXTERNAL, FLAGS], [FLAGS]),
  "js.object.typed-array-write-number": declaration(
    "js.object.typed-array-write-number",
    [EXTERNAL, FLAGS, FLAGS],
    [BOOLEAN],
  ),
  // (#9680) The `length` of a value that may be a TypedArray, NaN where the general read has to answer.
  "js.object.typed-array-read-length": declaration("js.object.typed-array-read-length", [EXTERNAL], [FLAGS]),
  // What a loop holds in front of it: the length of a TypedArray of Numbers, -1 for any other value, and what the
  // accesses take for its elements. Then the Number at an i32 place, NaN where it has none, and the write of one, which
  // does nothing there.
  "js.object.typed-array-held-length": declaration("js.object.typed-array-held-length", [EXTERNAL], [I32]),
  "js.object.typed-array-held-elements": declaration("js.object.typed-array-held-elements", [EXTERNAL], [EXTERNAL]),
  "js.object.typed-array-held-read": declaration("js.object.typed-array-held-read", [EXTERNAL, I32], [FLAGS]),
  "js.object.typed-array-held-write": declaration("js.object.typed-array-held-write", [EXTERNAL, I32, FLAGS], []),
  // (#9680) The same for an array that is dense or typed and only read.
  "js.object.steady-length": declaration("js.object.steady-length", [EXTERNAL], [I32]),
  "js.object.steady-elements": declaration("js.object.steady-elements", [EXTERNAL], [EXTERNAL]),
  "js.object.steady-number": declaration("js.object.steady-number", [EXTERNAL, I32], [FLAGS]),
  // (#8653) `typed-array-set` of a value converted by the TypedArray's [[ContentType]]: a Number or a BigInt.
  "js.object.typed-array-set-converted": declaration(
    "js.object.typed-array-set-converted",
    [EXTERNAL, FLAGS, EXTERNAL],
    [],
  ),
  // (#8332) A Uint8Array's text forms (`UINT8_ARRAY_TEXT_ALPHABETS`, `LAST_CHUNK_HANDLINGS`): the decoding of a String
  // under an alphabet and a last-chunk mode, as the count of its bytes below a maximum (-1 for a SyntaxError) and as
  // their write into a Uint8Array, answering the code units read; the encoding, with `omitPadding`.
  "js.object.uint8-array-decoded-length": declaration(
    "js.object.uint8-array-decoded-length",
    [EXTERNAL, I32, I32, FLAGS],
    [FLAGS],
  ),
  "js.object.uint8-array-decode": declaration("js.object.uint8-array-decode", [EXTERNAL, I32, I32, EXTERNAL], [FLAGS]),
  "js.object.uint8-array-encode": declaration("js.object.uint8-array-encode", [EXTERNAL, I32, BOOLEAN], [EXTERNAL]),
  // (#8365) A zero-filled SharedArrayBuffer of a checked byte length, as `create-array-buffer`'s.
  "js.object.create-shared-array-buffer": declaration("js.object.create-shared-array-buffer", [FLAGS], [EXTERNAL]),
  // (#8571) ArrayBufferCopyAndDetach of an ArrayBuffer to a checked byte length (NaN: its own), and what it answers
  // (`BUFFER_TRANSFER_MODE`).
  "js.object.transfer-array-buffer": declaration("js.object.transfer-array-buffer", [EXTERNAL, FLAGS, I32], [EXTERNAL]),
  // (#9725) An immutable copy of an ArrayBuffer's bytes: from an index, their count, and the end that it must still
  // reach; and whether a buffer, or the one that a view is on, is immutable.
  "js.object.buffer-slice-immutable": declaration(
    "js.object.buffer-slice-immutable",
    [EXTERNAL, FLAGS, FLAGS, FLAGS],
    [EXTERNAL],
  ),
  "js.object.buffer-is-immutable": declaration("js.object.buffer-is-immutable", [EXTERNAL], [BOOLEAN]),
  // (#8692) An ArrayBuffer of a checked byte length under a checked maximum (NaN: a fixed length); the TypeError where
  // one has a fixed length; its new checked byte length; whether a TypedArray follows its buffer's length.
  "js.object.create-resizable-array-buffer": declaration(
    "js.object.create-resizable-array-buffer",
    [FLAGS, FLAGS],
    [EXTERNAL],
  ),
  "js.object.require-resizable-array-buffer": declaration("js.object.require-resizable-array-buffer", [EXTERNAL], []),
  "js.object.resize-array-buffer": declaration("js.object.resize-array-buffer", [EXTERNAL, FLAGS], []),
  "js.object.view-tracks-length": declaration("js.object.view-tracks-length", [EXTERNAL], [BOOLEAN]),
  "js.object.view-fixed-length": declaration("js.object.view-fixed-length", [EXTERNAL], [BOOLEAN]),
  // (#8929) A SharedArrayBuffer of a checked byte length and maximum, as the resizable ArrayBuffer's, and its growth.
  "js.object.create-growable-shared-array-buffer": declaration(
    "js.object.create-growable-shared-array-buffer",
    [FLAGS, FLAGS],
    [EXTERNAL],
  ),
  "js.object.grow-shared-array-buffer": declaration("js.object.grow-shared-array-buffer", [EXTERNAL, FLAGS], []),
  // (#10122) Shared buffers in a memory with other programs: a buffer's name in all of them and another buffer by its name;
  // the write of a converted value where the element holds the bits of another; a waiter for such an element (0 where it is
  // another value), the number of waiters woken, whether one is, and whether it was when it left; and what tells this
  // program that one of its waiters is woken, with the wait for that, in milliseconds.
  "js.object.shared-buffer-name": declaration("js.object.shared-buffer-name", [EXTERNAL], [FLAGS]),
  "js.object.shared-buffer-named": declaration("js.object.shared-buffer-named", [FLAGS], [EXTERNAL]),
  "js.object.shared-element-replace": declaration(
    "js.object.shared-element-replace",
    [EXTERNAL, FLAGS, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.shared-element-wait": declaration("js.object.shared-element-wait", [EXTERNAL, FLAGS, EXTERNAL], [FLAGS]),
  "js.object.shared-element-notify": declaration("js.object.shared-element-notify", [EXTERNAL, FLAGS, FLAGS], [FLAGS]),
  "js.object.shared-waiter-woken": declaration("js.object.shared-waiter-woken", [FLAGS], [BOOLEAN]),
  "js.object.shared-waiter-leave": declaration("js.object.shared-waiter-leave", [FLAGS], [BOOLEAN]),
  "js.object.shared-mail": declaration("js.object.shared-mail", [], [FLAGS]),
  "js.object.shared-mail-wait": declaration("js.object.shared-mail-wait", [FLAGS, FLAGS], []),
  // (#10123) A question to the host of the threads (`thread-host.ts`).
  "js.object.ask-threads": declaration("js.object.ask-threads", [FLAGS, FLAGS, FLAGS], [FLAGS]),
  // (#7933) A keyed collection (`KEYED_COLLECTIONS[selector]`) and its entries, in insertion order by index: the
  // index of the live entry whose key is SameValue to one (negative for none), the next live index at or after one (-1
  // at the end), an entry's key or value (`COLLECTION_ENTRY`), a store into the entry `index` (a new entry where the
  // search for the key answered a negative one), and the removal of one entry or of all.
  "js.object.create-collection": declaration("js.object.create-collection", [I32], [EXTERNAL]),
  "js.object.collection-find": declaration("js.object.collection-find", [EXTERNAL, EXTERNAL], [FLAGS]),
  "js.object.collection-next": declaration("js.object.collection-next", [EXTERNAL, FLAGS], [FLAGS]),
  "js.object.collection-after": declaration("js.object.collection-after", [EXTERNAL, FLAGS], [FLAGS]),
  "js.object.collection-entry": declaration("js.object.collection-entry", [EXTERNAL, FLAGS, I32], [EXTERNAL]),
  "js.object.collection-put": declaration("js.object.collection-put", [EXTERNAL, FLAGS, EXTERNAL, EXTERNAL], []),
  "js.object.collection-remove": declaration("js.object.collection-remove", [EXTERNAL, FLAGS], []),
  "js.object.collection-clear": declaration("js.object.collection-clear", [EXTERNAL], []),
  // (#8038) A resume of a generator object's frame in the mode `selector` (`RESUME_MODE`) with the value it sends:
  // the value the frame yields or returns; then whether that resume completed the generator, or (#8139) yielded a
  // `yield*`'s inner result object.
  "js.object.generator-resume": declaration("js.object.generator-resume", [EXTERNAL, EXTERNAL, I32], [EXTERNAL]),
  "js.object.generator-done": declaration("js.object.generator-done", [EXTERNAL], [BOOLEAN]),
  "js.object.generator-delegated": declaration("js.object.generator-delegated", [EXTERNAL], [BOOLEAN]),
  // (#8386) Whether it stopped at an `await` of an async generator; and a new async generator over its record (the
  // coroutine, the state and the request queue), then that record.
  "js.object.generator-awaited": declaration("js.object.generator-awaited", [EXTERNAL], [BOOLEAN]),
  "js.object.create-async-generator": declaration("js.object.create-async-generator", [EXTERNAL], [EXTERNAL]),
  "js.object.async-generator-record": declaration("js.object.async-generator-record", [EXTERNAL], [EXTERNAL]),
  // (#8114) A new array iterator over an object, of the kind `selector` (`ITERATION_KINDS`), and (#8126) a new
  // Map or Set iterator over a collection; an iterator's [[IteratedObject]] (`null` once exhausted), next index and
  // kind; and the write of the first two.
  "js.object.create-array-iterator": declaration("js.object.create-array-iterator", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.create-map-iterator": declaration("js.object.create-map-iterator", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.create-set-iterator": declaration("js.object.create-set-iterator", [EXTERNAL, I32], [EXTERNAL]),
  // (#8129) A new String iterator over a string.
  "js.object.create-string-iterator": declaration("js.object.create-string-iterator", [EXTERNAL, I32], [EXTERNAL]),
  // (#8411) A new RegExp String iterator over the Array of its RegExp, string and flags.
  "js.object.create-regexp-string-iterator": declaration(
    "js.object.create-regexp-string-iterator",
    [EXTERNAL, I32],
    [EXTERNAL],
  ),
  // (#8361) A new iterator helper object over a state, of the kind `selector`.
  "js.object.create-iterator-helper": declaration("js.object.create-iterator-helper", [EXTERNAL, I32], [EXTERNAL]),
  // (#8371) Iterator.from's wrapper over a record.
  "js.object.create-iterator-wrapper": declaration("js.object.create-iterator-wrapper", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.iterator-object": declaration("js.object.iterator-object", [EXTERNAL], [EXTERNAL]),
  "js.object.iterator-index": declaration("js.object.iterator-index", [EXTERNAL], [FLAGS]),
  "js.object.iterator-kind": declaration("js.object.iterator-kind", [EXTERNAL], [I32]),
  "js.object.iterator-advance": declaration("js.object.iterator-advance", [EXTERNAL, EXTERNAL, FLAGS], []),
  // (#8565) A new pending DisposableStack over its resources (`null`: none), whether one is disposed, its resources,
  // the write of them with a new one on top, and their removal, which leaves the stack disposed.
  "js.object.create-disposable-stack": declaration("js.object.create-disposable-stack", [EXTERNAL], [EXTERNAL]),
  // (#8898) An AsyncDisposableStack alike, of the same slots.
  "js.object.create-async-disposable-stack": declaration(
    "js.object.create-async-disposable-stack",
    [EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.disposable-stack-disposed": declaration("js.object.disposable-stack-disposed", [EXTERNAL], [BOOLEAN]),
  "js.object.disposable-stack-capability": declaration("js.object.disposable-stack-capability", [EXTERNAL], [EXTERNAL]),
  "js.object.dispose-capability-resources": declaration(
    "js.object.dispose-capability-resources",
    [EXTERNAL],
    [EXTERNAL],
  ),
  "js.object.dispose-capability-push": declaration("js.object.dispose-capability-push", [EXTERNAL, EXTERNAL], []),
  "js.object.disposable-stack-take": declaration("js.object.disposable-stack-take", [EXTERNAL], [EXTERNAL]),
  // (#8039) A proxy (§10.5): the carrier test, ProxyCreate(target, handler), and its [[ProxyTarget]] and
  // [[ProxyHandler]]; (#8602) IsCallable of a value that may be one.
  "js.object.is-proxy": declaration("js.object.is-proxy", [EXTERNAL], [BOOLEAN]),
  "js.object.proxy-create": declaration("js.object.proxy-create", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.proxy-target": declaration("js.object.proxy-target", [EXTERNAL], [EXTERNAL]),
  "js.object.proxy-handler": declaration("js.object.proxy-handler", [EXTERNAL], [EXTERNAL]),
  "js.object.create-linked": declaration("js.object.create-linked", [EXTERNAL, EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.proxy-link": declaration("js.object.proxy-link", [EXTERNAL], [EXTERNAL]),
  "js.object.closes-cycle": declaration("js.object.closes-cycle", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.link-proxy": declaration("js.object.link-proxy", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.proxy-revoke": declaration("js.object.proxy-revoke", [EXTERNAL, EXTERNAL], []),
  "js.object.proxy-callable": declaration("js.object.proxy-callable", [EXTERNAL], [BOOLEAN]),
  // (#8385) An object's private elements by the class evaluation, its record, that gave them: whether a value has them,
  // and their addition, false where the object has them already.
  "js.object.private-elements-find": declaration("js.object.private-elements-find", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.private-elements-add": declaration("js.object.private-elements-add", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#8458) Its private field at an index of that class: the field, null without it; its addition with a value, given
  // how many the class has, false where the object has it already; and a found field's read and write.
  "js.object.private-field-find": declaration("js.object.private-field-find", [EXTERNAL, EXTERNAL, I32], [EXTERNAL]),
  "js.object.private-field-add": declaration(
    "js.object.private-field-add",
    [EXTERNAL, EXTERNAL, I32, I32, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.private-field-read": declaration("js.object.private-field-read", [EXTERNAL], [EXTERNAL]),
  "js.object.private-field-write": declaration("js.object.private-field-write", [EXTERNAL, EXTERNAL], []),
  // (#8071) A promise (§27.2.6): a new pending one, its state (-1 for any other value), its result, its settlement
  // (answering the reactions it held), a reaction's append and an [[AlreadyResolved]] record's claim, (#8091) a record's
  // element write; and the realm's job queue: a job's append and the queued jobs taken whole (null for none).
  "js.object.create-promise": declaration("js.object.create-promise", [], [EXTERNAL]),
  "js.object.promise-state": declaration("js.object.promise-state", [EXTERNAL], [FLAGS]),
  "js.object.promise-result": declaration("js.object.promise-result", [EXTERNAL], [EXTERNAL]),
  "js.object.promise-settle": declaration("js.object.promise-settle", [EXTERNAL, FLAGS, EXTERNAL], [EXTERNAL]),
  "js.object.promise-react": declaration("js.object.promise-react", [EXTERNAL, EXTERNAL], []),
  "js.object.promise-claim": declaration("js.object.promise-claim", [EXTERNAL], [BOOLEAN]),
  "js.object.promise-record-set": declaration("js.object.promise-record-set", [EXTERNAL, FLAGS, EXTERNAL], []),
  "js.object.enqueue-job": declaration("js.object.enqueue-job", [EXTERNAL], []),
  "js.object.take-jobs": declaration("js.object.take-jobs", [], [EXTERNAL]),
  // Three records of the realm, each the one that its first call passed: (#8846) the head of the agent's waiters, (#9327)
  // the watcher of rejections and (#9540) the async context.
  "js.object.agent-waiters": declaration("js.object.agent-waiters", [EXTERNAL], [EXTERNAL]),
  "js.object.rejection-watcher": declaration("js.object.rejection-watcher", [EXTERNAL], [EXTERNAL]),
  "js.object.async-context": declaration("js.object.async-context", [EXTERNAL], [EXTERNAL]),
  // (#7354 G1) A new error of the Error constructor `selector` (its index in `NATIVE_ERROR_CONSTRUCTORS`), with the
  // already converted `message`, or none for null; and the text of an error with a
  // converted `name` and `message` (§20.5.3.4 steps 7 to 9).
  "js.object.create-error": declaration("js.object.create-error", [EXTERNAL, I32], [EXTERNAL]),
  // (#10075) The error that JavaScript sees where another language raised `name` with `message`.
  "js.object.create-raised-error": declaration("js.object.create-raised-error", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.error-to-string": declaration("js.object.error-to-string", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#7354 F1b) A source function object's own properties, once, right after its closure is created: `length`,
  // `name` (a native string) and, for a constructor ((#7840) its `FUNCTION_CONSTRUCTOR_KIND`), `prototype`
  // (`source-function-object-bodies.ts`).
  "js.object.init-function": declaration("js.object.init-function", [EXTERNAL, EXTERNAL, FLAGS, I32, BOOLEAN], []),
  // (#7354 C2) Whether the second value is on the first's [[Prototype]] chain (OrdinaryHasInstance's walk).
  "js.object.inherits": declaration("js.object.inherits", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.function-inherits": declaration("js.object.function-inherits", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  "js.object.same-value": declaration("js.object.same-value", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // [[GetPrototypeOf]] of an ordinary or function object (`Object.getPrototypeOf`): its link, `null` at the root.
  "js.object.get-prototype-of": declaration("js.object.get-prototype-of", [EXTERNAL], [EXTERNAL]),
  // (#8167) ClassDefinitionEvaluation's link of a derived class's fresh `prototype` (an ordinary object) to its
  // heritage's (§15.7.14 step 8): an ordinary object, or else `null` (the caller passes no other value).
  "js.object.set-prototype-link": declaration("js.object.set-prototype-link", [EXTERNAL, EXTERNAL], []),
  // (#9317) The same link where the heritage's `prototype` is %Function.prototype%, which is no ordinary object.
  "js.object.link-function-prototype": declaration("js.object.link-function-prototype", [EXTERNAL], []),
  // (#8167) The same step's link of the derived class's constructor to its heritage, and (#9020, #9189) of any source
  // closure or bound function to a new [[Prototype]]: a function, an ordinary object or `null`.
  "js.object.link-constructor-heritage": declaration("js.object.link-constructor-heritage", [EXTERNAL, EXTERNAL], []),
  // (#7354 O1) The realm's half of the `Object` statics, after the caller's kind tests and ToPropertyKey: an object
  // (ordinary or function), a canonical key, and the descriptor object ToPropertyDescriptor reads, then
  // DefinePropertyOrThrow (`Object.defineProperty`); ObjectDefineProperties over an object's own enumerable properties
  // (`Object.defineProperties`, `Object.create`'s second argument); FromPropertyDescriptor of an own property, or
  // `undefined` (`Object.getOwnPropertyDescriptor`).
  "js.object.reflect-array-length": declaration(
    "js.object.reflect-array-length",
    [EXTERNAL, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.descriptor-define": declaration("js.object.descriptor-define", [EXTERNAL, EXTERNAL, EXTERNAL], []),
  // (#9125) `descriptor-define` of a data property whose attributes are known: its value and its descriptor word.
  "js.object.define-element-data": declaration(
    "js.object.define-element-data",
    [EXTERNAL, EXTERNAL, EXTERNAL, FLAGS],
    [],
  ),
  "js.object.descriptors-define": declaration("js.object.descriptors-define", [EXTERNAL, EXTERNAL], []),
  // (#8166) FromPropertyDescriptor(ToPropertyDescriptor(attributes)) onto an object: only the fields it has.
  "js.object.descriptor-fields": declaration("js.object.descriptor-fields", [EXTERNAL, EXTERNAL], []),
  "js.object.own-descriptor": declaration("js.object.own-descriptor", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#7574, #7710) A fresh realm array of an object's own keys, of the kind `OWN_KEY_LISTS` names.
  "js.object.own-names": declaration("js.object.own-names", [EXTERNAL], [EXTERNAL]),
  "js.object.own-enumerable-names": declaration("js.object.own-enumerable-names", [EXTERNAL], [EXTERNAL]),
  "js.object.own-symbols": declaration("js.object.own-symbols", [EXTERNAL], [EXTERNAL]),
  "js.object.own-keys": declaration("js.object.own-keys", [EXTERNAL], [EXTERNAL]),
  // (#9968) A fresh realm array of a plain object's own values, null where reading them could run code.
  "js.object.try-own-values": declaration("js.object.try-own-values", [EXTERNAL], [EXTERNAL]),
  // (#10006) The same of its entries, each a new array of key and value.
  "js.object.try-own-entries": declaration("js.object.try-own-entries", [EXTERNAL], [EXTERNAL]),
  // (#10000) Copies a plain object's own properties onto the object of a literal or a rest element, but those whose
  // keys the argument vector or null after it holds; false where that could run code.
  "js.object.try-copy-own": declaration("js.object.try-copy-own", [EXTERNAL, EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#10006) One source of `Object.assign` and its target; false where that could run code.
  "js.object.try-assign-own": declaration("js.object.try-assign-own", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#8157) Call(getter, this) of a getter the realm answers natively, through the kernel's own call.
  "js.object.call-getter": declaration("js.object.call-getter", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#9545) Makes a string what `RegExp.input` answers until the next match.
  "js.object.set-regexp-input": declaration("js.object.set-regexp-input", [EXTERNAL], [EXTERNAL]),
  // (#7727) IsExtensible and PreventExtensions of an ordinary or function object; SetIntegrityLevel and
  // TestIntegrityLevel, frozen when the i32 is 1, sealed when 0 (`object-static-bodies.ts`).
  "js.object.is-extensible": declaration("js.object.is-extensible", [EXTERNAL], [BOOLEAN]),
  "js.object.prevent-extensions": declaration("js.object.prevent-extensions", [EXTERNAL], [BOOLEAN]),
  "js.object.set-integrity": declaration("js.object.set-integrity", [EXTERNAL, I32], [BOOLEAN]),
  "js.object.test-integrity": declaration("js.object.test-integrity", [EXTERNAL, I32], [BOOLEAN]),
  // (#7354 P1, G1) The built-in function object the realm holds for `selector` (its index in
  // `NATIVE_VALUE_INTRINSICS`), and HasOwnProperty of a canonical key on an ordinary or function object, also
  // requiring the enumerable attribute when `selector` is 1.
  "js.object.intrinsic": declaration("js.object.intrinsic", [I32], [EXTERNAL]),
  "js.object.has-own": declaration("js.object.has-own", [EXTERNAL, EXTERNAL, I32], [BOOLEAN]),
  // (#7692) Whether a member the realm left out would answer the access (`UNHELD_ACCESS`, the selector) of a key
  // before any property the receiver's chain holds.
  "js.object.unheld": declaration("js.object.unheld", [EXTERNAL, EXTERNAL, I32], [BOOLEAN]),
  // (#9190) Whether a read of a string key reaches what the language, not the program, put there.
  "js.object.finds-built-in": declaration("js.object.finds-built-in", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#9315) As arrays: every object and function that the realm holds but the global object, and the own keys that one
  // of them has. `Reflect.ownKeys` refuses one whose other keys the program does not name.
  "js.object.built-ins": declaration("js.object.built-ins", [], [EXTERNAL]),
  "js.object.built-in-keys": declaration("js.object.built-in-keys", [EXTERNAL], [EXTERNAL]),
  // (#9315) The prototype a built-in stores: null also where the realm does not know it. It changes with the prototype.
  "js.object.built-in-link": declaration("js.object.built-in-link", [EXTERNAL], [EXTERNAL]),
  // (#9262) Freeze them. (#9315) The flag: leave the global object as it is.
  "js.object.freeze-built-ins": declaration("js.object.freeze-built-ins", [BOOLEAN], []),
  // (#9315) Give an object that is no proxy the mark of `harden`, or take it. Answers whether it had the mark.
  "js.object.harden-mark": declaration("js.object.harden-mark", [EXTERNAL, BOOLEAN], [BOOLEAN]),
  // (#9262) Whether that made the own property of the key read-only: then another object may still have its own.
  "js.object.may-override": declaration("js.object.may-override", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // (#7561) A new wrapper of the already converted primitive, for the wrapper constructor `selector` (its index in
  // `NATIVE_WRAPPER_CONSTRUCTORS`); and what the realm answers of a wrapper (`WRAPPER_DATA`): an object's primitive
  // data, or thisXValue where the method is a held wrapper prototype's `valueOf` / `toString`.
  "js.object.create-wrapper": declaration("js.object.create-wrapper", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.wrapper-data": declaration("js.object.wrapper-data", [EXTERNAL, EXTERNAL, I32], [EXTERNAL]),
  "js.object.number-format-exact": declaration("js.object.number-format-exact", [FLAGS, FLAGS, FLAGS], [EXTERNAL]),
  // (#8803) ToString's text of a finite number, rewritten as toExponential() writes it.
  "js.object.number-exponential-shortest": declaration("js.object.number-exponential-shortest", [EXTERNAL], [EXTERNAL]),
  // (#9242) ToString of a Number and the Number itself, in the default format of the locale `en-US`.
  "js.object.number-locale-text": declaration("js.object.number-locale-text", [EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.scan-ascii-word": declaration(
    "js.object.scan-ascii-word",
    [
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
    ],
    [EXTERNAL],
  ),
  "js.object.try-ascii-radix-reduction": declaration(
    "js.object.try-ascii-radix-reduction",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, I32],
    [FLAGS],
  ),
  "js.object.try-scanner-lookahead": declaration(
    "js.object.try-scanner-lookahead",
    [EXTERNAL, EXTERNAL, EXTERNAL, I32, I32],
    [I32],
  ),
  "js.object.try-ascii-word-entry": declaration(
    "js.object.try-ascii-word-entry",
    [
      ...Array.from({ length: ASCII_WORD_ENTRY_BITMAP }, () => EXTERNAL),
      ...Array.from({ length: ASCII_WORD_ENTRY_PARAMETERS - ASCII_WORD_ENTRY_BITMAP }, () => I32),
    ],
    [EXTERNAL],
  ),
  "js.object.ascii-switch-exit": declaration(
    "js.object.ascii-switch-exit",
    [EXTERNAL, EXTERNAL, EXTERNAL, I32, I32, I32, I32, I32, I32, I32, I32],
    [I32],
  ),
  "js.object.can-skip-literal-regexp-replace": declaration(
    "js.object.can-skip-literal-regexp-replace",
    [EXTERNAL, EXTERNAL, EXTERNAL],
    [BOOLEAN],
  ),
  "js.object.plain-regexp-test": declaration("js.object.plain-regexp-test", [EXTERNAL, EXTERNAL], [I32]),
  "js.object.try-regexp-test": declaration("js.object.try-regexp-test", [EXTERNAL, EXTERNAL], [I32]),
  // (#9204) The realm's own `test` (0) or `exec` (1), or `null`; and where such an `exec` begins, or -1.
  "js.object.own-regexp-method": declaration("js.object.own-regexp-method", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.regexp-start": declaration("js.object.regexp-start", [EXTERNAL, EXTERNAL], [I32]),
  "js.object.try-regexp-line-terminator-range": declaration(
    "js.object.try-regexp-line-terminator-range",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL],
    [I32],
  ),
  "js.object.try-ascii-token-region": declaration(
    "js.object.try-ascii-token-region",
    [
      ...Array.from({ length: ASCII_TOKEN_REGION_BITMAP }, () => EXTERNAL),
      ...Array.from({ length: ASCII_TOKEN_REGION_PARAMETERS - ASCII_TOKEN_REGION_BITMAP }, () => I32),
    ],
    [I32],
  ),
  "js.object.scan-ascii-terminator": declaration(
    "js.object.scan-ascii-terminator",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, I32, I32, I32, I32],
    [BOOLEAN],
  ),
  "js.object.advance-ascii-prefix": declaration(
    "js.object.advance-ascii-prefix",
    [EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, EXTERNAL, I32, I32, I32, I32, I32, I32, I32, I32],
    [I32],
  ),
  "js.object.scan-proven-trivia": declaration(
    "js.object.scan-proven-trivia",
    [
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      EXTERNAL,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
      I32,
    ],
    [I32],
  ),
  "js.object.init-source-function": declaration(
    "js.object.init-source-function",
    [EXTERNAL, EXTERNAL, FLAGS, I32, BOOLEAN, EXTERNAL],
    [],
  ),
  "js.object.has-source-text": declaration("js.object.has-source-text", [EXTERNAL], [BOOLEAN]),
  "js.object.source-text": declaration("js.object.source-text", [EXTERNAL], [EXTERNAL]),
  "js.object.built-in-name": declaration("js.object.built-in-name", [EXTERNAL], [EXTERNAL]),
  "js.object.init-ascii-method": declaration(
    "js.object.init-ascii-method",
    [EXTERNAL, EXTERNAL, FLAGS, I32, BOOLEAN, EXTERNAL],
    [],
  ),
  "js.object.string-char-code-at": declaration("js.object.string-char-code-at", [STRING, I32], [FLAGS]),
  // (#10985) The text of one unit.
  "js.object.text-of-unit": declaration("js.object.text-of-unit", [I32], [STRING]),
  // (#9133) What the read consists of (`read-flat-strings.ts`): is the string flat, the flat one with its characters,
  // and the unit of a flat string at one of its indices.
  "js.object.string-is-flat": declaration("js.object.string-is-flat", [STRING], [BOOLEAN]),
  "js.object.string-flatten": declaration("js.object.string-flatten", [STRING], [STRING]),
  "js.object.flat-string-unit": declaration("js.object.flat-string-unit", [STRING, I32], [I32]),
  "js.object.string-index-of": declaration("js.object.string-index-of", [EXTERNAL, EXTERNAL, I32], [I32]),
  "js.object.string-index-of-unit": declaration("js.object.string-index-of-unit", [STRING, I32], [I32]),
  "js.object.string-primitive-index": declaration("js.object.string-primitive-index", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.regexp-split": declaration("js.object.regexp-split", [EXTERNAL, EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.string-split": declaration("js.object.string-split", [EXTERNAL, EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.string-last-index-of": declaration("js.object.string-last-index-of", [EXTERNAL, EXTERNAL, I32], [I32]),
  // (#7693) The substring between two positions, clamped to the string and ordered.
  "js.object.string-substring": declaration("js.object.string-substring", [EXTERNAL, I32, I32], [EXTERNAL]),
  // (#8056) Whether the search string occurs at, or ends at, a position clamped to the string.
  "js.object.string-starts-with": declaration("js.object.string-starts-with", [EXTERNAL, EXTERNAL, I32], [BOOLEAN]),
  "js.object.string-ends-with": declaration("js.object.string-ends-with", [EXTERNAL, EXTERNAL, I32], [BOOLEAN]),
  // (#8055) `count` copies of a string; the caller validated the count and the result length.
  "js.object.string-repeat": declaration("js.object.string-repeat", [EXTERNAL, I32], [EXTERNAL]),
  "js.object.string-to-lower": declaration("js.object.string-to-lower", [EXTERNAL], [EXTERNAL]),
  "js.object.string-to-upper": declaration("js.object.string-to-upper", [EXTERNAL], [EXTERNAL]),
  "js.object.string-trim": declaration("js.object.string-trim", [EXTERNAL], [EXTERNAL]),
  "js.object.string-trim-start": declaration("js.object.string-trim-start", [EXTERNAL], [EXTERNAL]),
  "js.object.string-trim-end": declaration("js.object.string-trim-end", [EXTERNAL], [EXTERNAL]),
  // (#8588) CreateHTML's attribute value with every `"` replaced by `&quot;`.
  "js.object.string-escape-quote": declaration("js.object.string-escape-quote", [EXTERNAL], [EXTERNAL]),
  "js.object.has-source-closure-layout": declaration("js.object.has-source-closure-layout", [EXTERNAL], [BOOLEAN]),
  // (#7354 O2) IsConstructor (§7.2.4) of a function object: false for one `init-function` made without [[Construct]]
  // (an accessor).
  "js.object.is-constructor": declaration("js.object.is-constructor", [EXTERNAL], [BOOLEAN]),
  // (#7471) OrdinaryDelete (§10.1.10.1) of a canonical key on an ordinary or function object.
  "js.object.delete": declaration("js.object.delete", [EXTERNAL, EXTERNAL], [BOOLEAN]),
  // Internal construction of an unpublished String.fromCharCode result.
  "js.object.string-buffer": declaration("js.object.string-buffer", [FLAGS], [EXTERNAL]),
  "js.object.string-buffer-put": declaration("js.object.string-buffer-put", [EXTERNAL, FLAGS, FLAGS], []),
  // (#7377) EnumerateObjectProperties (§14.7.5.9) as a snapshot: a list of the string keys a for-in visits, empty
  // for `undefined` / `null`; (#9116) a new list, which takes keys at its end; a list's length, and its key at an
  // index.
  "js.object.for-in-keys": declaration("js.object.for-in-keys", [EXTERNAL], [EXTERNAL]),
  "js.object.key-list-create": declaration("js.object.key-list-create", [], [EXTERNAL]),
  "js.object.key-list-push": declaration("js.object.key-list-push", [EXTERNAL, EXTERNAL], []),
  // A sum misses with NaN, a count with a negative integer. Both resume the original loop.
  "js.object.try-sum-integers": declaration("js.object.try-sum-integers", [EXTERNAL], [FLAGS]),
  "js.object.try-count-truthy": declaration("js.object.try-count-truthy", [EXTERNAL], [I32]),
  "js.object.try-joined-key-length": declaration("js.object.try-joined-key-length", [EXTERNAL, I32], [I32]),
  "js.object.try-joined-keys": declaration("js.object.try-joined-keys", [EXTERNAL, EXTERNAL, I32], [EXTERNAL]),
  "js.object.key-list-length": declaration("js.object.key-list-length", [EXTERNAL], [I32]),
  "js.object.key-list-get": declaration("js.object.key-list-get", [EXTERNAL, I32], [EXTERNAL]),
  ...perArrayLiteral((name, length) =>
    declaration(
      name,
      Array.from({ length }, () => EXTERNAL),
      [EXTERNAL],
    ),
  ),
  // (#7352) ArrayCreate(length) (§10.4.2.2) on %Array.prototype%; a `length` that is no array length is a RangeError.
  "js.object.create-array": declaration("js.object.create-array", [FLAGS], [EXTERNAL]),
  "js.object.create-regexp": declaration("js.object.create-regexp", [I32], [EXTERNAL]),
  "js.object.shared-regexp": declaration("js.object.shared-regexp", [I32], [EXTERNAL]),
  // (#7699) RegExpAlloc and RegExpInitialize of a pattern and flags already converted to strings: the realm RegExp, a
  // SyntaxError for invalid flags or an invalid pattern, or `null` for a pattern the run-time compiler does not model.
  "js.object.construct-regexp": declaration("js.object.construct-regexp", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  // (#8423) The first RegExp takes the second's matcher, with its source and flags: RegExpInitialize of an object that
  // exists. It answers the first.
  "js.object.regexp-adopt-matcher": declaration("js.object.regexp-adopt-matcher", [EXTERNAL, EXTERNAL], [EXTERNAL]),
  "js.object.regexp-recompiles": declaration("js.object.regexp-recompiles", [EXTERNAL], [BOOLEAN]),
  "js.object.regexp-disown": declaration("js.object.regexp-disown", [EXTERNAL], [EXTERNAL]),
  "js.object.is-regexp": declaration("js.object.is-regexp", [EXTERNAL], [BOOLEAN]),
  // (#7700) Whether a RegExp is global, from its matcher, or -1 where an own property may shadow its flags.
  "js.object.regexp-global": declaration("js.object.regexp-global", [EXTERNAL], [I32]),
  "js.object.regexp-match": declaration("js.object.regexp-match", [EXTERNAL, EXTERNAL, FLAGS], [BOOLEAN]),
  // (#7715) RegExpBuiltinExec's result from the same operands: the match Array, or `null`.
  "js.object.regexp-exec": declaration("js.object.regexp-exec", [EXTERNAL, EXTERNAL, FLAGS], [EXTERNAL]),
  // (#7700) RegExp.prototype[@@replace] past its conversions, from the same operands and the replacement string.
  "js.object.regexp-replace": declaration(
    "js.object.regexp-replace",
    [EXTERNAL, EXTERNAL, FLAGS, EXTERNAL],
    [EXTERNAL],
  ),
  // (#7697) parseInt (§19.2.5) of a string and a radix already ToInt32-converted (0: none), and parseFloat (§19.2.4).
  "js.object.parse-int": declaration("js.object.parse-int", [EXTERNAL, FLAGS], [FLAGS]),
  // (#7771) JSON.parse of a string without a reviver, or (#9137) the parse record of it (`JSON_RESULT`).
  "js.object.json-parse": declaration("js.object.json-parse", [EXTERNAL, I32], [EXTERNAL]),
  // (#9137) `define-data` of a property of a function.
  "js.object.function-define-data": declaration(
    "js.object.function-define-data",
    [EXTERNAL, EXTERNAL, EXTERNAL, FLAGS],
    [],
  ),
  // (#9137) A field of a parse record (`JSON_RECORD`).
  "js.object.json-record": declaration("js.object.json-record", [EXTERNAL, I32], [EXTERNAL]),
  // (#8363) QuoteJSONString (§25.5.2.3) of a native string.
  "js.object.json-quote": declaration("js.object.json-quote", [EXTERNAL], [EXTERNAL]),
  // (#9239) The JSON text of plain data, or null where the general algorithm has to run.
  "js.object.json-plain-text": declaration("js.object.json-plain-text", [EXTERNAL], [EXTERNAL]),
  // (#8360) JSON.rawJSON's frozen object of a checked text.
  "js.object.create-raw-json": declaration("js.object.create-raw-json", [EXTERNAL], [EXTERNAL]),
  "js.object.parse-float": declaration("js.object.parse-float", [EXTERNAL], [FLAGS]),
  // (#8400) Annex B escape (§B.2.1.1) / unescape (§B.2.1.2) of a string the caller has ToString-converted.
  "js.object.escape": declaration("js.object.escape", [EXTERNAL], [EXTERNAL]),
  "js.object.unescape": declaration("js.object.unescape", [EXTERNAL], [EXTERNAL]),
  // (#9723) A string in the normalization form of a number (`NORMALIZATION_FORMS`).
  "js.object.string-normalize": declaration("js.object.string-normalize", [EXTERNAL, I32], [EXTERNAL]),
  // (#8402) Math.random (§21.3.2.27): the realm's generator, a number in [0, 1).
  "js.object.math-random": declaration("js.object.math-random", [], [FLAGS]),
  // (#8920) The environment's time (`host-time.ts`).
  "js.object.clock-now": declaration("js.object.clock-now", [], [FLAGS]),
  "js.object.agent-now": declaration("js.object.agent-now", [FLAGS], [FLAGS]),
  "js.object.agent-wait": declaration("js.object.agent-wait", [FLAGS, FLAGS], [FLAGS]),
  "js.object.agent-rest": declaration("js.object.agent-rest", [FLAGS, FLAGS], [FLAGS]),
  // (#9168) What a program exchanges with its page (`page-abi.ts`).
  "js.object.intl": declaration("js.object.intl", [FLAGS, FLAGS], [FLAGS]),
  "js.object.page-exchange": declaration("js.object.page-exchange", [FLAGS], [FLAGS]),
  // (#10218) What it exchanges with the QuickJS in it (`engine-abi.ts`).
  "js.object.engine": declaration("js.object.engine", [FLAGS, FLAGS], [FLAGS]),
  "js.object.component-invoke": declaration("js.object.component-invoke", [FLAGS, FLAGS], [FLAGS]),
  /** (#9387) `() -> bits`: 32 random bits of the host. */
  "js.object.host-random": declaration("js.object.host-random", [], [FLAGS]),
  // (#9314) A whole string between the module and its embedder (`text-copy-abi.ts`).
  "js.object.text-address": declaration("js.object.text-address", [EXTERNAL], [FLAGS]),
  "js.object.text-from-mailbox": declaration("js.object.text-from-mailbox", [EXTERNAL], []),
  "js.object.text-to-mailbox": declaration("js.object.text-to-mailbox", [EXTERNAL], []),
  // (#9157) The host's part in what the program prints (`host-io.ts`).
  "js.object.host-flush": declaration("js.object.host-flush", [FLAGS], [FLAGS]),
  "js.object.host-exit": declaration("js.object.host-exit", [FLAGS], [FLAGS]),
  "js.object.host-status": declaration("js.object.host-status", [FLAGS], [FLAGS]),
  // (#9287) What `process` and `node:fs` of a command ask the system.
  ...perSystemContract({ number: FLAGS, bytes: EXTERNAL, text: EXTERNAL }, (name, parameters) =>
    declaration(systemContract(name), parameters, [FLAGS]),
  ),
  "js.object.encode-uri": declaration("js.object.encode-uri", [EXTERNAL], [EXTERNAL]),
  "js.object.encode-uri-component": declaration("js.object.encode-uri-component", [EXTERNAL], [EXTERNAL]),
  "js.object.decode-uri": declaration("js.object.decode-uri", [EXTERNAL], [EXTERNAL]),
  "js.object.decode-uri-component": declaration("js.object.decode-uri-component", [EXTERNAL], [EXTERNAL]),
  // (#7732) The realm's exact BigInt carrier of a native string (StringToBigInt; null where it is no
  // StringIntegerLiteral) and of an integral f64; a carrier's format in an f64 radix 2–36.
  "js.object.bigint-from-string": declaration("js.object.bigint-from-string", [EXTERNAL], [EXTERNAL]),
  "js.object.bigint-from-number": declaration("js.object.bigint-from-number", [FLAGS], [EXTERNAL]),
  "js.object.bigint-to-string": declaration("js.object.bigint-to-string", [EXTERNAL, FLAGS], [EXTERNAL]),
  // (#8349) `a <operation> b` of two BigInt carriers (the operation a `BIGINT_ARITHMETIC` value), and a BigInt's
  // ordering (-1, 0, 1) against another BigInt or against a Number (NaN where the Number is NaN).
  "js.object.bigint-arithmetic": declaration("js.object.bigint-arithmetic", [EXTERNAL, EXTERNAL, FLAGS], [EXTERNAL]),
  "js.object.bigint-compare": declaration("js.object.bigint-compare", [EXTERNAL, EXTERNAL], [FLAGS]),
  "js.object.bigint-compare-number": declaration("js.object.bigint-compare-number", [EXTERNAL, FLAGS], [FLAGS]),
  // (#7732) `typeof v === "bigint"`: the realm's own carrier test.
  "js.object.is-bigint": declaration("js.object.is-bigint", [EXTERNAL], [BOOLEAN]),
  // (#7934) A new Symbol with a native-string description (null: none); a Symbol's description, a native string or
  // null (a well-known one's is its name); `typeof v === "symbol"`, the realm's own carrier test.
  "js.object.symbol-create": declaration("js.object.symbol-create", [EXTERNAL], [EXTERNAL]),
  "js.object.symbol-for": declaration("js.object.symbol-for", [EXTERNAL], [EXTERNAL]),
  "js.object.symbol-key-for": declaration("js.object.symbol-key-for", [EXTERNAL], [EXTERNAL]),
  // (#8359) Math.sumPrecise's exact sum: a new state, a Number added to it, its rounded sum.
  "js.object.sum-precise-new": declaration("js.object.sum-precise-new", [], [EXTERNAL]),
  "js.object.sum-precise-add": declaration("js.object.sum-precise-add", [EXTERNAL, FLAGS], []),
  "js.object.sum-precise-result": declaration("js.object.sum-precise-result", [EXTERNAL], [FLAGS]),
  // (#9141) The stack of running joins: whether an object's join starts (it was not running), and the end of the last.
  "js.object.join-enter": declaration("js.object.join-enter", [EXTERNAL], [BOOLEAN]),
  "js.object.join-leave": declaration("js.object.join-leave", [], []),
  // (#10062) Whether iterating the value is a walk over the indices of an array. No says nothing.
  "js.object.iterates-by-indices": declaration("js.object.iterates-by-indices", [EXTERNAL], [BOOLEAN]),
  // (#10084) Whether a new array is iterated by the realm's own functions. No says nothing.
  "js.object.keeps-array-iterator": declaration("js.object.keeps-array-iterator", [], [BOOLEAN]),
  "js.object.symbol-description": declaration("js.object.symbol-description", [EXTERNAL], [EXTERNAL]),
  "js.object.is-symbol": declaration("js.object.is-symbol", [EXTERNAL], [BOOLEAN]),
});

/**
 * (#7354 O2) The contracts that can store a function value as an accessor half: the object literal's `get` / `set`
 * and the descriptor statics. The realm calls such a half on a later [[Get]] / [[Set]].
 */
const ACCESSOR_DEFINING: ReadonlySet<string> = new Set<OrdinaryObjectRuntimeFeature>([
  "js.object.define-accessor",
  "js.object.bind-export",
  "js.object.descriptor-define",
  "js.object.reflect-array-length",
  "js.object.descriptors-define",
]);
export const definesAccessors = (symbol: string): boolean => ACCESSOR_DEFINING.has(symbol);

/** The operations that answer a new object. (`js.object.create-index` creates a property of an object it is given.) */
const OBJECT_CREATING: ReadonlySet<string> = new Set(
  Object.values(DECLARATIONS)
    .filter(({ feature, results }) => feature.startsWith("js.object.create-") && results.length > 0)
    .map(({ feature }) => feature),
);
export const createsObject = (feature: string | undefined): boolean =>
  feature !== undefined && OBJECT_CREATING.has(feature);

/** Exact semantic binding only; neither display names nor runtime aliases qualify. */
export function irOrdinaryObjectCallableDeclaration(ref: IrFuncRef): IrRuntimeCallableDeclaration | undefined {
  if (ref.binding.kind !== "intrinsic" || !Object.hasOwn(DECLARATIONS, ref.binding.symbol)) return undefined;
  return DECLARATIONS[ref.binding.symbol as OrdinaryObjectRuntimeFeature];
}

/** Symbolic obligations only. Backend resources and receiver coverage require separate acceptance. */
export const ORDINARY_OBJECT_RUNTIME_PROVIDERS: readonly RuntimeProviderDefinition[] = Object.freeze(
  ORDINARY_OBJECT_RUNTIME_FEATURES.map((feature, index) =>
    Object.freeze({
      id: ORDINARY_OBJECT_RUNTIME_PROVIDER_IDS[index]!,
      feature,
      dependencies: Object.freeze([]),
      hostCapabilities: Object.freeze([]),
      supportedTargets: Object.freeze(["standalone"] as const),
      supportedBackends: RUNTIME_BACKENDS,
      implementation: Object.freeze({ kind: "runtime-callable", symbol: feature } as const),
    }),
  ),
);

export function ordinaryObjectProviderMismatch(provider: RuntimeProviderDefinition): string | undefined {
  return canonicalProviderMismatch(ORDINARY_OBJECT_RUNTIME_PROVIDERS, provider, "ordinary object callable");
}

export function ordinaryObjectCallablePolicyMismatch(
  feature: RuntimeFeature,
  policy: RuntimeManifestPolicy,
): string | undefined {
  if (!Object.hasOwn(DECLARATIONS, feature)) return undefined;
  return policy.target === "standalone" ? undefined : `${feature} requires the standalone target`;
}

function freshRecordDeclaration(initializer: FreshRecordInitializer) {
  return declaration(
    initializer,
    [EXTERNAL, ...Array.from({ length: FRESH_RECORD_OPERANDS }, () => EXTERNAL), I32],
    [BOOLEAN],
  );
}
