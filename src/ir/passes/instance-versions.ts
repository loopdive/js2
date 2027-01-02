// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9936) What a function is for a call that hands it an object of a known class. A function that also takes objects
 * from outside of the program tests each object and has the general property access behind the test. For such a call
 * only the reads of the struct are left, which `inline-small.ts` then finds small enough to copy.
 */
import { instructionsUsing } from "../analysis/function-uses.js";
import type { IrFunction, IrInstrCall, IrValueId } from "../core/nodes.js";
import { cleanUp } from "./clean-up.js";
import { type ClassOf, foldInstanceTests, type KnownClass, type KnownParameters } from "./fold-instance-tests.js";

/** The parameters that a function uses, with their positions, and its versions so far. */
function calleeWithoutVersions(fn: IrFunction) {
  const usersOf = instructionsUsing(fn);
  const used = fn.params.map(({ value }, index) => [index, value] as const);
  return { used: used.filter(([, value]) => usersOf(value).length > 0), versions: new Map<string, IrFunction>() };
}

export class InstanceVersions {
  readonly #callees = new Map<IrFunction, ReturnType<typeof calleeWithoutVersions>>();

  /** `finish` is what else to do with a version whose parameters are known. */
  constructor(private readonly finish = (version: IrFunction, _known: KnownParameters): IrFunction => version) {}

  /** `callee` for arguments of the classes that `classOf` knows, or undefined where they tell it nothing. */
  of(call: IrInstrCall, callee: IrFunction, classOf: ClassOf): IrFunction | undefined {
    const classes = new Map<IrValueId, KnownClass>();
    let known = this.#callees.get(callee);
    if (!known) this.#callees.set(callee, (known = calleeWithoutVersions(callee)));
    const { used, versions } = known;
    let key = "";
    for (const [index, value] of used) {
      const given = classOf(call.args[index]!);
      if (!given) continue;
      classes.set(value, given);
      key += `${index} ${given.shape.classId} ${given.exact} ${given.isPresent};`;
    }
    if (classes.size === 0) return undefined;
    let version = versions.get(key);
    // No registry: the allocations that go here stay in the function itself.
    if (!version) {
      version = this.finish(cleanUp(foldInstanceTests(callee, classes), { decidedBranches: "take-arm" }), classes);
      versions.set(key, version);
    }
    return version;
  }
}
