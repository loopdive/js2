// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9738) `get RegExp.prototype.flags` (§22.2.6.4) of a Proxy: each flag's [[Get]] may run a trap, which the kernel's
 * getter (`regexp-accessor-bodies.ts`), the answer for every other `this`, cannot call.
 */
import { RE_FLAGS } from "../../runtime/contracts/regexp-bytecode.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import { namedKey } from "./dynamic-realm-calls.js";
import { byProxy } from "./proxy-dispatch.js";
import { CARRIER, STRING, carried } from "./dynamic-value-types.js";
import type { Arm } from "./dynamic-value-chains.js";

/** The getter over a Proxy, or `otherwise` over any other `this`. */
export const flagsThroughProxy =
  (otherwise: Algorithm): Algorithm =>
  (b, call, result) => {
    const { instr, receiver } = call;
    const ofProxy =
      (proxy: typeof receiver): Arm =>
      (r) => {
        const none = b.fresh();
        let flags = none;
        const reads = RE_FLAGS.flatMap(([name, letter]) => {
          const [value, truth, more] = [b.fresh(), b.fresh(), b.fresh()];
          const before = flags;
          flags = more;
          const { key, instrs } = namedKey(b, name);
          const withLetter: Arm = (s) => {
            const text = b.fresh();
            return [b.text(letter, text), b.concat(before, text, s)];
          };
          return [
            ...instrs,
            ...computedMemberAccess(
              b.memberAccess,
              { instr, recv: proxy, key, guarded: false, mode: { kind: "read" } },
              value,
            ),
            b.intrinsic(instr, "js.value.to_boolean", [value], truth),
            b.branch(truth, withLetter, (s) => [carried(before, s)], more, STRING),
          ];
        });
        return [b.text("", none), ...reads, carried(flags, r)];
      };
    return byProxy(
      b,
      instr,
      receiver,
      ofProxy,
      (object) => (r) => otherwise(b, { ...call, receiver: object }, r),
      CARRIER,
    )(result);
  };
