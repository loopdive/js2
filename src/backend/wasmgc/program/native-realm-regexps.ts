// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REGEXP_TEST_PROBES } from "../../../shared/contracts/regexp-test-probes.js";
import type { NativeRealmDescription } from "../../../ir/program/native-realm-requirements.js";
import type { reserveNativeObjectLayouts } from "../resources/native-object-layouts.js";
import { heldRegExpAccessors, reserveNativeRealmRegExpAccessors } from "../resources/native-realm-regexp-accessors.js";
import { reserveNativeRealmRegExpLegacy } from "../resources/native-realm-regexp-legacy.js";
import { reserveNativeRealmRegExpMatch, reserveNativeRealmRegExpResources } from "../resources/native-realm-regexp.js";
import { reserveNativeRegExpPatternCompiler } from "../resources/native-regexp-pattern-compiler.js";
import { reserveSharedRegExpLiterals } from "../resources/native-regexp-shared-literals.js";
import type { NativeStringFlattenReservations } from "../resources/native-string-flatten.js";
import type { NativeRealmReservations } from "./native-realm.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

/** The realm's RegExp object, its matcher, its pattern compiler and its accessors, each where the program needs it. */
export function reserveRealmRegExps(
  tx: PhysicalModuleReservations,
  pack: NativeRealmReservations,
  flatten: NativeStringFlattenReservations,
  features: NativeRealmDescription["features"],
  layouts: ReturnType<typeof reserveNativeObjectLayouts>,
) {
  const { key, intrinsics } = pack.requirements.description;
  const { literals: regexpLiterals, words } = pack.strings.regexp ?? {};
  const regexpUses = {
    test: features.some((feature) => feature === "js.object.regexp-match" || REGEXP_TEST_PROBES.has(feature)),
    exec: features.includes("js.object.regexp-exec"),
    split: features.includes("js.object.regexp-split"),
    replace: features.includes("js.object.regexp-replace"),
    global: features.includes("js.object.regexp-global"),
  };
  // (#7699) A RegExp constructed from strings compiles its pattern at run time.
  const regexpCompiler =
    regexpLiterals && words && features.includes("js.object.construct-regexp")
      ? reserveNativeRegExpPatternCompiler(tx, key + ":regexp-compiler", {
          words,
          carrier: regexpLiterals.carrier,
          flatten,
          texts: pack.strings.strings.literals.map(({ text }) => text),
        })
      : undefined;
  const regexp = regexpLiterals
    ? reserveNativeRealmRegExpResources(tx, key + ":regexp", {
        object: layouts.object,
        propMap: layouts.propMap,
        propEntry: layouts.propEntry,
        literals: regexpLiterals,
        recompiles: features.includes("js.object.regexp-adopt-matcher"),
        ...(regexpCompiler ? { compiler: regexpCompiler } : {}),
      })
    : undefined;
  const matching = regexpLiterals && words && Object.values(regexpUses).includes(true) ? regexpLiterals : undefined;
  const regexpLegacy = reserveNativeRealmRegExpLegacy(
    tx,
    key + ":regexp-legacy",
    intrinsics,
    flatten.stringPack.layout,
    matching && words && { carrier: matching.carrier, words },
    features.includes("js.object.set-regexp-input"),
  );
  const regexpMatch =
    regexp && matching && words
      ? reserveNativeRealmRegExpMatch(
          tx,
          key + ":regexp-vm",
          regexp,
          matching,
          words,
          flatten,
          regexpUses,
          regexpLegacy?.record,
        )
      : undefined;
  // (#7739) The getters of %RegExp.prototype% the realm holds, which the kernel's entries call.
  const heldAccessors = heldRegExpAccessors(intrinsics);
  const regexpAccessors = heldAccessors.length
    ? reserveNativeRealmRegExpAccessors(tx, key + ":regexp-accessors", heldAccessors)
    : undefined;
  // (#9231) The RegExp of a literal that js2 asks by itself.
  const regexpShared =
    regexp && regexpLiterals && features.includes("js.object.shared-regexp")
      ? reserveSharedRegExpLiterals(tx, key + ":regexp-shared", regexp, regexpLiterals.programs.length)
      : undefined;
  return { regexp, regexpMatch, regexpCompiler, regexpAccessors, regexpLegacy, regexpShared };
}
