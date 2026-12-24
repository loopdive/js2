// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8572, #8897) The algorithms of the realm's global functions called through a value (`["%41"].map(decodeURI)`), over
 * the contracts and tests their direct calls have (`ir/realm/realm-static-call.ts`).
 */
import type { GlobalFunctionName, RealmStringFunctionName } from "../../shared/contracts/realm-string-functions.js";
import type { IrInstr } from "../core/nodes.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { testsNumber } from "./dynamic-number-predicates.js";
import { int32 } from "./dynamic-number-steps.js";
import { operand, realmCall } from "./dynamic-realm-calls.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { REALM_STRING_FUNCTIONS } from "./realm-string-function-contracts.js";
import { argumentString } from "./string-operands.js";

/** §19.2.6, §B.2.1: ToString of the first argument, then the contract, whose answer is the dynamic value. */
const textFunction =
  (name: RealmStringFunctionName): Algorithm =>
  (b, { instr, args }, result) => {
    const string = b.fresh();
    return [...argumentString(b, instr, args[0], string), realmCall(REALM_STRING_FUNCTIONS[name], [string], result)];
  };

/** §19.2.4-5: ToString of the first argument, then `parseInt`'s ToInt32 of the radix, then the contract. */
const numberParser =
  (name: "parseInt" | "parseFloat"): Algorithm =>
  (b, { instr, args }, result) => {
    const [string, answer] = [b.fresh(), b.fresh()];
    const operands = [string];
    const radix: IrInstr[] = [];
    if (name === "parseInt") {
      const second = operand(b, instr, args[1]);
      const [number, whole] = [b.fresh(), b.fresh()];
      radix.push(...second.instrs, ...b.toNumber(instr, second.value, number), ...int32(b, number, whole));
      operands.push(whole);
    }
    return [
      ...argumentString(b, instr, args[0], string),
      ...radix,
      realmCall(REALM_STRING_FUNCTIONS[name], operands, answer),
      b.intrinsic(instr, "js.number.box", [answer], result),
    ];
  };

/** §19.2.2-3: ToNumber of the first argument, then the test. */
const numberTest =
  (name: "isFinite" | "isNaN"): Algorithm =>
  (b, { instr, args }, result) => {
    const number = b.fresh();
    const first = operand(b, instr, args[0]);
    return [
      ...first.instrs,
      ...b.toNumber(instr, first.value, number),
      ...boxedBoolean(b, instr, testsNumber(b, name, number), result),
    ];
  };

export function globalFunctionCall(name: GlobalFunctionName): Algorithm {
  switch (name) {
    case "parseInt":
    case "parseFloat":
      return numberParser(name);
    case "isFinite":
    case "isNaN":
      return numberTest(name);
    default:
      return textFunction(name);
  }
}
