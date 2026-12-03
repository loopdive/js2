// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7739) The body of a %RegExp.prototype% getter, `(this) -> value` (§22.2.6.13 `source`; the flag getters of
 * §22.2.6 share its shape): a realm RegExp answers from its own slots; %RegExp.prototype% itself answers the getter's
 * value for it (step 3.a, `"(?:)"` for `source`); any other receiver is the TypeError of step 3.b.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";

export interface RegExpAccessorOperands {
  /** Where the realm creates RegExp objects: their carrier, and the answer `read` leaves from one on the stack. */
  readonly regexp?: { readonly carrierTypeIdx: number; readonly read: readonly Instr[] };
  /** The global holding %RegExp.prototype%. */
  readonly prototype: number;
  readonly sameValue: FuncHandle;
  readonly prototypeAnswer: readonly Instr[];
  readonly incompatible: readonly Instr[];
}

export function buildRegExpAccessorBody(d: RegExpAccessorOperands): { locals: LocalDef[]; body: Instr[] } {
  const receiver: Instr[] = [{ op: "local.get", index: 0 }, { op: "any.convert_extern" }];
  const answer = (value: readonly Instr[]): Instr[] => [...value, { op: "return" }];
  const fromRegExp: Instr[] = d.regexp
    ? [
        ...receiver,
        { op: "ref.test", typeIdx: d.regexp.carrierTypeIdx },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [...receiver, { op: "ref.cast", typeIdx: d.regexp.carrierTypeIdx }, ...answer(d.regexp.read)],
        },
      ]
    : [];
  return {
    locals: [],
    body: [
      ...fromRegExp,
      { op: "local.get", index: 0 },
      { op: "global.get", index: d.prototype },
      { op: "call", funcIdx: d.sameValue },
      { op: "if", blockType: { kind: "empty" }, then: answer(d.prototypeAnswer) },
      ...d.incompatible,
    ],
  };
}
