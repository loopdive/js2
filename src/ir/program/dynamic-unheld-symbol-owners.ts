// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7934, #8541) The built-in objects that lack a well-known symbol's property in the realm, and the guard that stops an
 * access by a Symbol key where its walk reaches one, for `dynamic-member-access.ts`.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import type { MemberAccessBuilders, MemberSite } from "./dynamic-member-access.js";
import type { Abort } from "./dynamic-member-reads.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { BOOLEAN, booleanConst, type Arm } from "./dynamic-value-chains.js";
import { keyPathReaches } from "./unmodelled-keys.js";

/**
 * A built-in object `id` whose own property under the access's Symbol key the realm left out; `omits` where the key is
 * known only at run time: the symbols it left out there.
 */
interface UnheldOwner {
  readonly id: string;
  readonly omits?: readonly WellKnownSymbolName[];
}

/** Every object that leaves out a well-known symbol's property, with the symbols it leaves out. */
export function omittedSymbols(b: MemberAccessBuilders): readonly UnheldOwner[] {
  const entries = [...b.unheldSymbolKeys];
  return [...new Set(entries.flatMap(([, ids]) => ids))].map((id) => ({
    id,
    omits: entries.filter(([, ids]) => ids.includes(id)).map(([name]) => name),
  }));
}

/** Whether the Symbol `key` is one of `names`, into the Boolean `result`. */
const isOneOfSymbols =
  (b: MemberAccessBuilders, instr: IrInstr, key: IrValueId, names: readonly WellKnownSymbolName[]): Arm =>
  (result) =>
    names.reduceRight<Arm>(
      (otherwise, name) => (r) => {
        const [symbol, same] = [b.fresh(), b.fresh()];
        return [
          ...wellKnownSymbol(b, name, symbol),
          b.intrinsic(instr, "js.value.strict_eq", [key, symbol], same),
          b.branch(same, (s) => [booleanConst(true, s)], otherwise, r, BOOLEAN),
        ];
      },
      (r) => [booleanConst(false, r)],
    )(result);

/** `test` where `condition` holds, else false. */
const onlyFor =
  (b: MemberAccessBuilders, condition: Arm, test: Arm): Arm =>
  (result) => {
    const holds = b.fresh();
    return [...condition(holds), b.branch(holds, test, (r) => [booleanConst(false, r)], result, BOOLEAN)];
  };

/**
 * `accessSymbolKey` past its identity-only walk: `ordinary`, unless the walk from the receiver reaches one of
 * `owners` before an own `key`, where the realm left out the property `spelled` names.
 */
export function unheldOwnersGuard(
  b: MemberAccessBuilders,
  { instr, recv, key, mode }: MemberSite,
  spelled: string,
  owners: readonly UnheldOwner[],
  resultType: IrType,
  ordinary: Arm,
  abort: Abort,
): Arm {
  return owners.reduceRight<Arm>(
    (otherwise, { id, omits }) =>
      (s) => {
        const reaches: Arm = (out) => keyPathReaches(b, recv, id, key, out);
        const missing = (out: IrValueId) => abort(`the realm does not hold ${id}[${spelled}]`, out);
        const unheld = (out: IrValueId) => {
          if (mode.kind !== "write") return missing(out);
          // A writable inherited iterator permits a new own property. If a projected property above
          // the missing descriptor would intercept [[Set]], the ordinary kernel cannot perform that write.
          const [proto, same, found] = [b.fresh(), b.fresh(), b.fresh()];
          return [
            ...b.realmIntrinsic(id, proto),
            b.intrinsic(instr, "js.value.strict_eq", [recv, proto], same),
            b.branch(
              same,
              missing,
              (t) => [
                realmCall("js.object.has", [recv, key], found),
                b.branch(found, missing, ordinary, t, resultType),
              ],
              out,
              resultType,
            ),
          ];
        };
        const answers = b.fresh();
        // Few keys are one of these symbols, and to compare costs less than the walk.
        const left = omits === undefined ? reaches : onlyFor(b, isOneOfSymbols(b, instr, key, omits), reaches);
        return [...left(answers), b.branch(answers, unheld, otherwise, s, resultType)];
      },
    ordinary,
  );
}
