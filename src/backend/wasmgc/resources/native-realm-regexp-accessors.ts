// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7739) %RegExp.prototype%'s getters (§22.2.6), each `__realm_regexp_<name>(this)`: the algorithms their kernel
 * entries call (`NativeBuiltinFunctionDependencies.algorithms`). `source` and the flag getters read a realm RegExp's
 * matcher: its source (EscapeRegExpPattern's text, for a literal and a constructed RegExp alike) or one bit of its
 * flags. `flags` reads the flag getters through the kernel's [[Get]], with the realm's ToBoolean.
 */
import {
  REGEXP_FLAG_GETTERS,
  REGEXP_PROTOTYPE_ID,
  REGEXP_PROTOTYPE_SOURCE,
  regexpGetterId,
  type RegExpAccessor,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { RE_FLAG_BITS } from "../../../runtime/contracts/regexp-bytecode.js";
import { builtinFailure, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { RE_FIELD_FLAGS, RE_FIELD_SOURCE } from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import {
  buildRegExpAccessorBody,
  buildRegExpFlagsBody,
} from "../../../runtime/wasmgc/values/regexp-accessor-bodies.js";
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { FuncHandle, Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { REALM_REGEXP_MATCHER_FIELD, type reserveNativeRealmRegExpResources } from "./native-realm-regexp.js";
import { realmToBooleanDefinition, type NativeSourceObjectDependencies } from "./native-source-objects.js";

const EXT = { kind: "externref" } as const;

/** The getters `held` of %RegExp.prototype%, each reserved, and (for `flags`) the ToBoolean it calls. */
export function reserveNativeRealmRegExpAccessors(
  tx: PhysicalModuleReservations,
  key: string,
  held: readonly RegExpAccessor[],
) {
  const getters = held.map((name) => ({
    name,
    token: tx.reserveFunction(`${key}:${name}`, `__realm_regexp_${name}`, { params: [EXT], results: [EXT] }),
  }));
  const toBoolean = held.includes("flags")
    ? tx.reserveFunction(key + ":to-boolean", "__realm_regexp_to_boolean", {
        params: [EXT],
        results: [{ kind: "i32" }],
      })
    : undefined;

  /** `regexp`: where the realm creates RegExp objects, their resources. */
  function fill(
    kernel: BuiltinFunctionPropertyOperands,
    d: {
      /** The kernel's [[Get]]. */
      readonly get: FuncHandle;
      readonly values: NativeSourceObjectDependencies["values"]["types"];
      readonly layout: NativeStringLayout;
      readonly regexp?: Pick<ReturnType<typeof reserveNativeRealmRegExpResources>, "carrier" | "matcher">;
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
    /** A flag getter's answer from the flags word: whether its bit is set, as a realm boolean. */
    const flagBit = (name: RegExpAccessor): Instr[] => {
      const flag = REGEXP_FLAG_GETTERS.find(([getter]) => getter === name)![1];
      return [
        { op: "i32.const", value: RE_FLAG_BITS.find(([character]) => character === flag)![1] },
        { op: "i32.and" },
        { op: "i32.const", value: 0 },
        { op: "i32.ne" },
        { op: "struct.new", typeIdx: d.values.boxedBoolean.typeIndex },
        { op: "extern.convert_any" },
      ];
    };
    const body = (name: RegExpAccessor) => {
      if (name === "source")
        return accessor(RE_FIELD_SOURCE, [{ op: "extern.convert_any" }], kernel.text(REGEXP_PROTOTYPE_SOURCE));
      if (name === "flags")
        return buildRegExpFlagsBody({
          objectTypeIdx: kernel.objectTypeIdx,
          match: kernel.match,
          get: d.get,
          toBoolean: toBoolean!.handle,
          text: kernel.text,
          flags: REGEXP_FLAG_GETTERS.map(([getter, flag]) => [getter, flag.charCodeAt(0)] as const),
          flatStringTypeIdx: d.layout.nativeStrTypeIdx,
          stringDataTypeIdx: d.layout.nativeStrDataTypeIdx,
          incompatible: builtinFailure(kernel),
        });
      return accessor(RE_FIELD_FLAGS, flagBit(name), builtinUndefined(kernel));
    };
    for (const { name, token } of getters) tx.fillFunction(token, body(name));
    if (toBoolean) tx.fillFunction(toBoolean, realmToBooleanDefinition(d.values, d.layout.anyStrTypeIdx));
  }
  return Object.freeze({
    algorithms: Object.freeze(Object.fromEntries(getters.map(({ name, token }) => [regexpGetterId(name), token]))),
    functions: Object.freeze([...getters.map(({ token }) => token), ...(toBoolean ? [toBoolean] : [])]),
    fill,
  });
}
