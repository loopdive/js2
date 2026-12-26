// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9702) A member access that instances of sealed constructors answer with a getter or setter of their prototypes: a
 * direct call of its body (`sealed-calls.ts`) with the instance as `this`.
 */
import { inheritedAccessors } from "../analysis/object-flow/inherited-accessors.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { throwUnlessInstance } from "./present-values.js";
import type { Callables, SealedCallable } from "./sealed-callables.js";
import { isOneOf, runBody, type SealedBodies } from "./sealed-calls.js";
import type { SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import type { SealedAccess } from "./sealed-facts.js";
import { type MemberSite, namedKey, prototypeSlot } from "./sealed-members.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

/** What the instances of some of an access's receivers run, or undefined where the property has no such accessor. */
export interface SealedAccessors {
  readonly receivers: readonly SealedConstructor[];
  readonly get: SealedCallable | undefined;
  readonly set: SealedCallable | undefined;
}

/** The accessors that the instances find under `key`: `sealed-constructors.ts` has seen to it that each has a body. */
export function accessorsUnder(
  key: string,
  instances: readonly AbstractObject[],
  constructors: SealedConstructors,
  callableOf: Callables,
): readonly SealedAccessors[] {
  const found = new Map<SealedCallable | undefined, Map<SealedCallable | undefined, SealedConstructor[]>>();
  for (const instance of instances) {
    const pair = inheritedAccessors(instance, key);
    if (!pair) continue;
    const [get, set] = [pair.get && callableOf(pair.get), pair.set && callableOf(pair.set)];
    const bySetter = found.get(get) ?? new Map<SealedCallable | undefined, SealedConstructor[]>();
    found.set(get, bySetter.set(set, [...(bySetter.get(set) ?? []), constructors.of(instance)!]));
  }
  return [...found].flatMap(([get, bySetter]) => [...bySetter].map(([set, receivers]) => ({ receivers, get, set })));
}

/** `others` is the access of the receivers without an accessor under the key. */
export class AccessorMember implements MemberSite {
  constructor(
    private readonly access: SealedAccess,
    private readonly accessors: readonly SealedAccessors[],
    private readonly others: MemberSite | undefined,
    private readonly shapes: SealedShapes,
    private readonly bodies: SealedBodies,
  ) {}

  read(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    const get = () => builder.emitDynMemberGet(receiver, namedKey(builder, this.access.key));
    return this.#run(
      builder,
      receiver,
      get,
      this.others?.readDynamic.bind(this.others, builder, receiver),
      (row, self) => (row.get ? runBody(builder, this.bodies.get(row.get)!, self, []) : builder.emitDynUndefined()),
    );
  }

  readDynamic(builder: IrFunctionBuilder, receiver: IrValueId): IrValueId {
    return boxed(builder, this.read(builder, receiver));
  }

  write(builder: IrFunctionBuilder, receiver: IrValueId, value: IrValueId, sloppy: boolean): void {
    /** Without a setter the store does nothing, or throws in strict code, on whatever object it is. */
    const storeIn = (object: IrValueId): IrValueId => {
      builder.emitDynMemberSet(object, namedKey(builder, this.access.key), boxed(builder, value), sloppy);
      return builder.emitDynUndefined();
    };
    const storeInOther = () => {
      this.others!.write(builder, receiver, value, sloppy);
      return builder.emitDynUndefined();
    };
    this.#run(
      builder,
      receiver,
      () => storeIn(receiver),
      this.others && storeInOther,
      (row, self) =>
        row.set
          ? runBody(builder, this.bodies.get(row.set)!, self, [value])
          : storeIn(prototypeSlot(builder, self, this.shapes.header)),
    );
  }

  /** `general` is the operation on a value that is no instance, and `other` that on one without the accessor. */
  #run(
    builder: IrFunctionBuilder,
    receiver: IrValueId,
    general: () => IrValueId,
    other: (() => IrValueId) | undefined,
    run: (accessors: SealedAccessors, self: IrValueId) => IrValueId,
  ): IrValueId {
    const { receivers, hasOtherReceivers, mayBeNullish } = this.access;
    const isInstance = !hasOtherReceivers;
    const self =
      isInstance && mayBeNullish
        ? throwUnlessInstance(builder, receiver, this.shapes.commonOf(receivers), general)
        : receiver;
    const last = other ?? (hasOtherReceivers ? general : undefined);
    const from = (index: number): IrValueId => {
      const row = this.accessors[index];
      if (!row) return boxed(builder, last!());
      const isLast = !last && index === this.accessors.length - 1;
      if (isLast && index === 0) return run(row, self);
      const own = () => boxed(builder, run(row, self));
      if (isLast) return own();
      return builder.emitIfElseValue(
        isOneOf(builder, self, row.receivers, this.shapes),
        own,
        () => from(index + 1),
        irDynamic(),
      );
    };
    return from(0);
  }
}
