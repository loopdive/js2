// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) What a function is for a call that hands it an object of a known class. A function that also takes objects
 * from outside of the program tests each object and has the general property access behind the test. For such a call
 * only the reads of the struct are left, which `inline-small.ts` then finds small enough to copy.
 */
import { instructionsUsing } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IrFunction, IrInstrCall, IrValueId } from "../core/nodes.js";
import { cleanUp } from "./clean-up.js";
import { foldInstanceTests, type KnownClass, knownClassOf } from "./fold-instance-tests.js";

export class InstanceVersions {
  readonly #versions = new Map<IrFunction, Map<string, IrFunction>>();

  /** `callee` without the tests that the objects of `call` answer, or undefined where there are none. */
  of(caller: IrFunction, call: IrInstrCall, callee: IrFunction): IrFunction | undefined {
    const known = new Map<IrValueId, KnownClass>();
    const usersOf = instructionsUsing(callee);
    let key = "";
    for (const [index, { value }] of callee.params.entries()) {
      const isTested = usersOf(value).some(({ kind }) => kind === "class.instanceof");
      const given = isTested && knownClassOf(call.args[index]!, definitionsOf(caller), irValueTypes(caller));
      if (!given) continue;
      known.set(value, given);
      key += `${index} ${given.shape.classId} ${given.exact};`;
    }
    if (known.size === 0) return undefined;
    let versions = this.#versions.get(callee);
    if (!versions) this.#versions.set(callee, (versions = new Map()));
    let version = versions.get(key);
    // No registry: the allocations that go here stay in the function itself.
    if (!version)
      versions.set(key, (version = cleanUp(foldInstanceTests(callee, known), { decidedBranches: "take-arm" })));
    return version;
  }
}
