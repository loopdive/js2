// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8431) The RegExp that @@matchAll (§22.2.6.9) and @@split (§22.2.6.14) construct and run over: a species copy. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { constructValue } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { crossesRealms } from "./dynamic-value-kinds.js";
import { constructShared, constructThroughProxies, notAConstructor } from "./dynamic-proxy-invocation.js";
import { unlessProxy } from "./proxy-target-checks.js";
import { constructRegExp } from "./dynamic-regexp-construction.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER } from "./dynamic-value-types.js";

/** `then` over Construct(`species`, « `regexp`, `flags` »); a Proxy it makes is the abort of `method`. */
export const overSpeciesCopy =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    method: string,
    species: IrValueId,
    [regexp, flags]: readonly [regexp: IrValueId, flags: IrValueId],
    then: (copy: IrValueId) => Arm,
  ): Arm =>
  (result) => {
    const made = b.fresh();
    const args = [regexp, flags];
    const construct = (callee: IrValueId) => constructValue(b.functionOperations, instr, callee, args);
    const custom = crossesRealms(b.program)
      ? constructShared(b, instr, species, args, notAConstructor(b, instr))
      : constructThroughProxies(b, instr, species, args, construct);
    const intrinsic = identityTest(b, instr, REGEXP_ID, species, constructRegExp(b, instr, regexp, flags));
    return [
      ...intrinsic.instrs,
      b.branch(intrinsic.cond, intrinsic.answer, custom, made, CARRIER),
      ...unlessProxy(b, instr, made, `${method} with a Proxy species`, then, CARRIER)(result),
    ];
  };
