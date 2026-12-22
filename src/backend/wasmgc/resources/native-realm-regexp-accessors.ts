// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7739) %RegExp.prototype%'s getters (§22.2.6), each `__realm_regexp_<name>(this)`: the algorithms their kernel
 * entries call (`NativeBuiltinFunctionDependencies.algorithms`). `source` and the flag getters read a realm RegExp's
 * matcher: its source (EscapeRegExpPattern's text, for a literal and a constructed RegExp alike) or one bit of its
 * flags. `flags` reads the flag getters through the kernel's [[Get]], with the realm's ToBoolean.
 */
import {
  REGEXP_ACCESSORS,
  REGEXP_PROTOTYPE_ID,
  REGEXP_PROTOTYPE_SOURCE,
  regexpGetterId,
  type RegExpAccessor,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { RE_FLAGS } from "../../../runtime/contracts/regexp-bytecode.js";
import { builtinFailure, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { RE_FIELD_FLAGS, RE_FIELD_SOURCE } from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import {
  buildRegExpAccessorBody,
  buildRegExpFlagsBody,
} from "../../../runtime/wasmgc/values/regexp-accessor-bodies.js";
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { proxyOperand } from "./native-realm-proxies.js";
import { REALM_REGEXP_MATCHER_FIELD, type reserveNativeRealmRegExpResources } from "./native-realm-regexp.js";

const EXT = { kind: "externref" } as const;
const missingToBoolean = (): never => {
  throw new Error("native RegExp flags requires the planned ToBoolean");
};

/** The getters of %RegExp.prototype% a realm whose intrinsics are `intrinsics` holds. */
export const heldRegExpAccessors = (intrinsics: readonly string[]): RegExpAccessor[] =>
  REGEXP_ACCESSORS.filter((name) => intrinsics.includes(regexpGetterId(name)));

/** The getters `held` of %RegExp.prototype%, each reserved. */
export function reserveNativeRealmRegExpAccessors(
  tx: PhysicalModuleReservations,
  key: string,
  held: readonly RegExpAccessor[],
) {
  const getters = held.map((name) => ({
    name,
    token: tx.reserveFunction(`${key}:${name}`, `__realm_regexp_${name}`, { params: [EXT], results: [EXT] }),
  }));

  function fill(
    kernel: BuiltinFunctionPropertyOperands,
    d: {
      /** The kernel's [[Get]]. */
      readonly get: FuncHandle;
      /** The dynamic value owner's ToBoolean, planned where the realm holds `flags` (`nativeRealmNeedsToBoolean`). */
      readonly toBoolean?: FuncHandle;
      readonly boxedBoolean: TypeReservation;
      readonly layout: NativeStringLayout;
      /** Where the realm creates RegExp objects: their resources. */
      readonly regexp?: Pick<ReturnType<typeof reserveNativeRealmRegExpResources>, "carrier" | "matcher">;
      /** Where the realm holds proxies: their carrier. */
      readonly proxies?: TypeReservation;
    },
  ): void {
    const { regexp } = d;
    /**
     * The getter that answers, for a realm RegExp, the field `fieldIdx` of its matcher as `answer` leaves it, and
     * `prototypeAnswer` for %RegExp.prototype%.
     */
    const accessor = (fieldIdx: number, answer: Instr[], prototypeAnswer: Instr[]) =>
      buildRegExpAccessorBody({
        ...(regexp && {
          regexp: {
            carrierTypeIdx: regexp.carrier.typeIndex,
            read: [
              { op: "struct.get", typeIdx: regexp.carrier.typeIndex, fieldIdx: REALM_REGEXP_MATCHER_FIELD },
              { op: "struct.get", typeIdx: regexp.matcher.typeIndex, fieldIdx },
              ...answer,
            ],
          },
        }),
        prototype: kernel.objects.find(({ id }) => id === REGEXP_PROTOTYPE_ID)!.global,
        sameValue: kernel.sameValue,
        prototypeAnswer,
        incompatible: builtinFailure(kernel),
      });
    /** A flag getter's answer from the flags word: whether `bit` is set, as a realm boolean. */
    const flagBit = (bit: number): Instr[] => [
      { op: "i32.const", value: bit },
      { op: "i32.and" },
      { op: "i32.const", value: 0 },
      { op: "i32.ne" },
      { op: "struct.new", typeIdx: d.boxedBoolean.typeIndex },
      { op: "extern.convert_any" },
    ];
    const body = (name: RegExpAccessor) => {
      if (name === "source")
        return accessor(RE_FIELD_SOURCE, [{ op: "extern.convert_any" }], kernel.text(REGEXP_PROTOTYPE_SOURCE));
      if (name === "flags")
        return buildRegExpFlagsBody({
          objectTypeIdx: kernel.objectTypeIdx,
          ...proxyOperand(tx, d.proxies),
          match: kernel.match,
          get: d.get,
          toBoolean: d.toBoolean ?? missingToBoolean(),
          text: kernel.text,
          flags: RE_FLAGS.map(([getter, flag]) => [getter, flag.charCodeAt(0)] as const),
          flatStringTypeIdx: d.layout.nativeStrTypeIdx,
          stringDataTypeIdx: d.layout.nativeStrDataTypeIdx,
          incompatible: builtinFailure(kernel),
        });
      const [, , bit] = RE_FLAGS.find(([getter]) => getter === name)!;
      return accessor(RE_FIELD_FLAGS, flagBit(bit), builtinUndefined(kernel));
    };
    for (const { name, token } of getters) tx.fillFunction(token, body(name));
  }
  return Object.freeze({
    algorithms: Object.freeze(Object.fromEntries(getters.map(({ name, token }) => [regexpGetterId(name), token]))),
    functions: Object.freeze(getters.map(({ token }) => token)),
    fill,
  });
}
