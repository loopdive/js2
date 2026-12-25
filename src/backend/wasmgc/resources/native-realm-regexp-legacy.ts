// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9545) %RegExp%'s legacy static accessors (`RegExp.$1`, `RegExp.input`, …), in `native-realm-regexp-accessors.ts`'
 * shape: one function per part of the last match, which the kernel entries of its names call
 * (`NativeBuiltinFunctionDependencies.algorithms`), and the globals the realm's matches record themselves in. A realm
 * that holds none of the accessors records nothing.
 */
import { REGEXP_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  REGEXP_LEGACY_PARTS,
  regexpLegacyId,
  type RegExpLegacyPart,
} from "../../../runtime/contracts/realm-regexp-legacy.js";
import { builtinFailure, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { globalGet, ifEmpty, localGet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  buildRegExpLegacyPart,
  lastParenPart,
  legacySlots,
  recordRegExpMatch,
  setLegacyInput,
  storedInput,
  type RegExpLastMatch,
  type RegExpMatchLocals,
} from "../../../runtime/wasmgc/values/regexp-legacy-bodies.js";
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** The parts of the last match whose accessors a realm of `intrinsics` holds, each with the ids of its getters. */
const heldParts = (intrinsics: readonly string[]) =>
  REGEXP_LEGACY_PARTS.flatMap(([names, part]) => {
    const getters = names.map((name) => regexpLegacyId("get", name)).filter((id) => intrinsics.includes(id));
    return getters.length === 0 ? [] : [{ name: names[0]!, part, getters }];
  });

export type NativeRealmRegExpLegacy = NonNullable<ReturnType<typeof reserveNativeRealmRegExpLegacy>>;

/** `undefined` where the realm of `intrinsics` holds no legacy static. `matches`: the types of a realm that matches. */
export function reserveNativeRealmRegExpLegacy(
  tx: PhysicalModuleReservations,
  key: string,
  intrinsics: readonly string[],
  layout: NativeStringLayout,
  matches: { readonly carrier: TypeReservation; readonly words: TypeReservation } | undefined,
  setsInput: boolean,
) {
  const parts = heldParts(intrinsics);
  if (parts.length === 0 && !setsInput) return undefined;
  const global = (name: string, type: ValType) =>
    tx.reserveGlobal(`${key}:${name}`, `__regexp_last_${name}`, type, true);
  const nullable = (typeIdx: number) => ({ kind: "ref_null", typeIdx }) as const;
  const input = global("input", nullable(layout.anyStrTypeIdx));
  const match = matches && {
    ...matches,
    matcher: global("matcher", nullable(matches.carrier.typeIndex)),
    subject: global("subject", nullable(layout.nativeStrTypeIdx)),
    start: global("start", I32),
    slice: tx.reserveFunction(`${key}:part`, "__regexp_last_part", { params: [I32, I32], results: [EXT] }),
  };
  const accessors = parts.map(({ name, part, getters }) => ({
    part,
    getters,
    get: tx.reserveFunction(`${key}:get:${name}`, `__realm_regexp_last_${name}`, { params: [EXT], results: [EXT] }),
  }));

  const setInput = setsInput
    ? tx.reserveFunction(`${key}:set-input`, "__realm_regexp_set_input", { params: [EXT], results: [EXT] })
    : undefined;

  const lastMatch = (from: NonNullable<typeof match>): RegExpLastMatch => ({
    matcher: tx.physicalIndex(from.matcher),
    subject: tx.physicalIndex(from.subject),
    start: tx.physicalIndex(from.start),
    input: tx.physicalIndex(input),
  });

  /** What answers each part, the realm's function `search` finding the captures again. */
  function answers(empty: readonly NeutralInstr[], search: FunctionReservation | undefined) {
    const stored = tx.physicalIndex(input);
    if (!match || !search)
      return (part: RegExpLegacyPart) => (part === "input" ? storedInput(stored, empty) : [...empty]);
    const last = lastMatch(match);
    const operands = {
      last,
      carrier: match.carrier.typeIndex,
      flatString: layout.nativeStrTypeIdx,
      words: match.words.typeIndex,
      empty,
    };
    tx.fillGlobal(match.matcher, [{ op: "object.null", type: operands.carrier }]);
    tx.fillGlobal(match.subject, [{ op: "object.null", type: operands.flatString }]);
    tx.fillGlobal(match.start, [{ op: "i32.const", value: 0 }]);
    tx.fillFunction(match.slice, buildRegExpLegacyPart({ ...operands, search: search.handle }));
    return (part: RegExpLegacyPart) =>
      part === "input"
        ? storedInput(stored, storedInput(last.subject, empty))
        : part === "lastParen"
          ? lastParenPart(operands, match.slice.handle)
          : legacySlots(part, match.slice.handle);
  }

  function fill(kernel: BuiltinFunctionPropertyOperands, search: FunctionReservation | undefined): void {
    tx.fillGlobal(input, [{ op: "object.null", type: layout.anyStrTypeIdx }]);
    const answer = answers(kernel.text(""), search);
    const { singleton } = kernel.entries.find(({ id }) => id === REGEXP_ID)!;
    for (const { part, get } of accessors)
      tx.fillFunction(get, {
        locals: [],
        // The accessors are %RegExp%'s own: a subclass is a TypeError like any other receiver.
        body: [
          localGet(0),
          globalGet(singleton),
          { op: "value.from_object" },
          { op: "call", funcIdx: kernel.sameValue },
          { op: "i32.eqz" },
          ifEmpty(builtinFailure(kernel)),
          ...answer(part),
        ],
      });
    if (setInput)
      tx.fillFunction(setInput, {
        locals: [],
        body: [...setLegacyInput(tx.physicalIndex(input), layout.anyStrTypeIdx), ...builtinUndefined(kernel)],
      });
  }

  return Object.freeze({
    algorithms: Object.freeze(
      Object.fromEntries(accessors.flatMap(({ getters, get }) => getters.map((id) => [id, get] as const))),
    ),
    functions: Object.freeze([
      ...(match ? [match.slice] : []),
      ...accessors.map(({ get }) => get),
      ...(setInput ? [setInput] : []),
    ]),
    globals: Object.freeze([input, ...(match ? [match.matcher, match.subject, match.start] : [])]),
    /** Where the realm matches: what makes a match the last one ({@link recordRegExpMatch}); fill phase only. */
    ...(match && {
      record: (found: RegExpMatchLocals) => recordRegExpMatch(lastMatch(match), layout.anyStrTypeIdx, found),
    }),
    ...(setInput && { setInput }),
    fill,
  });
}
