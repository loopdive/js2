// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) §10.1.14 GetPrototypeFromConstructor's step 4, in a program that makes realms: the default prototype is the
 * one of the constructor's realm. The program writes one shared function per default prototype, which runs in the realm
 * of its operand, a function (`dynamic-default-prototype.ts` is its body).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { CARRIER } from "./dynamic-value-types.js";
import { sharedCall, type SharedFunction } from "./shared-function-family.js";

const DEFAULT_PROTOTYPE_HELPER = "__ir_default_prototype:";

/** The catalog id of the prototype a helper symbol answers, if it is one of the family. */
export const defaultPrototypeOfHelper = (symbol: string): string | undefined =>
  symbol.startsWith(DEFAULT_PROTOTYPE_HELPER) ? symbol.slice(DEFAULT_PROTOTYPE_HELPER.length) : undefined;

/** The shared function a helper symbol names, if it is one of the family. */
export const sharedDefaultPrototype = (symbol: string): SharedFunction | undefined => {
  const id = defaultPrototypeOfHelper(symbol);
  return id === undefined
    ? undefined
    : { name: `__default_prototype:${id}`, parameters: ["constructor"], realmOfParameter: 0 };
};

/** The prototype `id` of the realm of the constructor `fn` (§7.3.24 GetFunctionRealm), into `result`. */
export const defaultPrototype = (instr: Pick<IrInstr, "site">, id: string, fn: IrValueId, result: IrValueId): IrInstr =>
  sharedCall(instr, DEFAULT_PROTOTYPE_HELPER + id, [fn], result, CARRIER);
