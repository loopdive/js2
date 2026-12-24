// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) The operations explicit resource management runs on its resources, whoever holds them. The resources of a
 * DisposeCapability are a list linked from the last one added, `null` when empty: a resource is an argument vector
 * `[method, this, previous, ...arguments]`, `previous` the resources before it. {@link addDisposableResource} adds a
 * value's own `@@dispose`, {@link callResource} any other call; {@link disposeResources} calls each alike. An
 * async capability's ({@link addAsyncDisposableResource}, {@link asyncCallResource}) are disposed by a frame
 * (`async/async-disposal.ts`).
 */
import { RESOURCE } from "../../shared/contracts/dynamic-disposal-helper.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { suppressedError } from "./dynamic-error-constructors.js";
import { VALUE, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { computedMemberAccess } from "./dynamic-member-access.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, attempt, callSpliced, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { Arm } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, statementIf } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The resources of a new DisposeCapability. */
export const noResources = (result: IrValueId): IrInstr => ({
  kind: "const",
  value: { kind: "null", ty: CARRIER },
  result,
  resultType: CARRIER,
});

/** The resources `previous` with one more on top, into `result`. */
export type ResourceOn = (previous: IrValueId, result: IrValueId) => IrInstr[];

/** The resource whose disposal calls `method` on `self` with `args`. */
export type CallResource = (
  b: ObjectStaticBuilders,
  method: IrValueId,
  self: IrValueId,
  args: readonly IrValueId[],
) => ResourceOn;

export const callResource: CallResource = (b, method, self, args) => (previous, result) =>
  vectorOf(b, [method, self, previous, ...args], result);

/** (#8898) {@link callResource} whose disposal awaits the call's answer. */
export const asyncCallResource: CallResource = (b, method, self, args) => (previous, result) => {
  const none = b.fresh();
  return [noResources(none), ...vectorOf(b, [method, self, previous, none, none, ...args], result)];
};

/**
 * AddDisposableResource(`value`): `add` puts the resource made of `value` and its method on the capability. The method is
 * read first, and its getter may add resources too, so `add` reads those of the capability after it.
 */
export type AddResource = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  add: (resource: ResourceOn) => IrInstr[],
) => IrInstr[];

const invalidResource =
  (b: ObjectStaticBuilders, instr: IrInstr, message: string): Arm =>
  (r) =>
    typeErrorAnswer(b, instr, message, r);

/** Get(`object`, @@`name`) of a resource into `method`. */
function readDisposer(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  name: "dispose" | "asyncDispose",
  method: IrValueId,
): IrInstr[] {
  const key = b.fresh();
  b.kinds.learn(key, ["symbol"]);
  const site = { instr, recv: object, key, wellKnown: name, mode: { kind: "read" } } as const;
  return [...wellKnownSymbol(b, name, key), ...computedMemberAccess(b.memberAccess, site, method)];
}

/** `method`, which `object` holds at @@`name`; a TypeError where it is not callable. */
const callableDisposer =
  (b: ObjectStaticBuilders, instr: IrInstr, name: string, method: IrValueId): Arm =>
  (r) => {
    const callable = b.callable(instr, method);
    const invalid = invalidResource(b, instr, `Property [Symbol.${name}] of the resource is not a function`);
    return [...callable.instrs, b.branch(callable.cond, (s) => [carried(method, s)], invalid, r, CARRIER)];
  };

/** GetDisposeMethod(`object`, sync-dispose): its `@@dispose`, read once; a TypeError where it is missing. */
const syncDisposer =
  (b: ObjectStaticBuilders, instr: IrInstr) =>
  (object: IrValueId): Arm =>
  (r) => {
    const method = b.fresh();
    return [...readDisposer(b, instr, object, "dispose", method), ...callableDisposer(b, instr, "dispose", method)(r)];
  };

/**
 * GetDisposeMethod(`object`, async-dispose): its `@@asyncDispose`, or its `@@dispose` where that is `undefined` or `null`,
 * after `standsIn` has run.
 */
const asyncDisposer =
  (b: ObjectStaticBuilders, instr: IrInstr, standsIn: (object: IrValueId) => IrInstr[]) =>
  (object: IrValueId): Arm =>
  (r) => {
    const [method, missing] = [b.fresh(), b.fresh()];
    return [
      ...readDisposer(b, instr, object, "asyncDispose", method),
      ...b.anyKind(instr, ["undefined", "null"], method, missing),
      b.branch(
        missing,
        (s) => [...standsIn(object), ...syncDisposer(b, instr)(object)(s)],
        callableDisposer(b, instr, "asyncDispose", method),
        r,
        CARRIER,
      ),
    ];
  };

/**
 * The method of CreateDisposableResource(`value`) for a `value` that is neither `undefined` nor `null`: what `disposer`
 * answers for it, into `result`; a TypeError where `value` is no Object.
 */
function disposeMethodOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  disposer: (object: IrValueId) => Arm,
  result: IrValueId,
): IrInstr[] {
  const objects = objectKinds(b.kinds.kindsOf(value));
  const lookup: Arm = (r) => {
    const object = b.fresh();
    b.kinds.learn(object, objects);
    return [carried(value, object), ...disposer(object)(r)];
  };
  const object = b.holds(instr, value, objects);
  const noObject = invalidResource(b, instr, "A disposable resource must be an object, null or undefined");
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      // The legalization may know that the value is no Object (`using x = null`): no kind is left to read a method of.
      objects.length === 0 ? noObject : lookup,
      noObject,
      result,
      CARRIER,
    ),
  ];
}

/** AddDisposableResource(`value`, sync-dispose): `undefined` and `null` add nothing. */
export const addDisposableResource: AddResource = (b, instr, value, add) => {
  const absent = b.holds(instr, value, ["undefined", "null"]);
  const method = b.fresh();
  const found = disposeMethodOf(b, instr, value, syncDisposer(b, instr), method);
  return [...absent.instrs, statementIf(absent.cond, [], [...found, ...add(callResource(b, method, value, []))])];
};

/**
 * AddDisposableResource(`value`, async-dispose): `undefined` and `null` add a resource without a method, whose disposal
 * only awaits.
 */
export const addAsyncDisposableResource: AddResource = (b, instr, value, add) => {
  const drops = b.slot("drops the disposer's answer", VALUE);
  const [none, dropped, method] = [b.fresh(), b.fresh(), b.fresh()];
  const absent = b.holds(instr, value, ["undefined", "null"]);
  const disposer = asyncDisposer(b, instr, (object) => [writeSlot(drops, object)]);
  return [
    noResources(none),
    writeSlot(drops, none),
    ...absent.instrs,
    b.branch(
      absent.cond,
      (r) => [carried(none, r)],
      (r) => disposeMethodOf(b, instr, value, disposer, r),
      method,
      CARRIER,
    ),
    readSlot(drops, dropped, CARRIER),
    ...add((previous, result) => vectorOf(b, [method, value, previous, none, dropped], result)),
  ];
};

/** The completion DisposeResources carries from one disposal to the next: whether it is a throw, and what it throws. */
interface PendingThrow {
  /** The completion before the first disposal: a throw of `error`, or a normal one. */
  readonly open: (error?: IrValueId) => IrInstr[];
  /**
   * `step`, one Dispose. What it throws becomes the completion's value, or, where a throw is already pending, a
   * SuppressedError of both (DisposeResources step 1.b).
   */
  readonly run: (step: IrInstr[]) => IrInstr;
  /** The throw, where the completion is one; else what follows runs. */
  readonly close: () => IrInstr[];
  /** What the completion, a throw, throws. */
  readonly error: (result: IrValueId) => IrInstr;
}

function pendingThrow(b: ObjectStaticBuilders): PendingThrow {
  const thrown = b.slot("disposal has thrown", { kind: "i32" });
  const value = b.slot("disposal error", VALUE);
  const writeThrown = (state: boolean): IrInstr[] => {
    const constant = b.fresh();
    return [booleanConst(state, constant), writeSlot(thrown, constant)];
  };
  const whereThrown = (then: (pending: IrValueId) => IrInstr[], otherwise: IrInstr[] = []): IrInstr[] => {
    const [cond, pending] = [b.fresh(), b.fresh()];
    return [
      readSlot(thrown, cond, BOOLEAN),
      statementIf(cond, [readSlot(value, pending, CARRIER), ...then(pending)], otherwise),
    ];
  };
  return {
    // The value is written for a normal completion too: a generator's frame joins only slots every path has written.
    open: (error) => {
      const none = b.fresh();
      const written = error === undefined ? [noResources(none), writeSlot(value, none)] : [writeSlot(value, error)];
      return [...writeThrown(error !== undefined), ...written];
    },
    run: (step) =>
      attempt(b, "disposal", step, (error) =>
        whereThrown(
          (pending) => {
            const both = b.fresh();
            return [...suppressedError(b, error, pending, both), writeSlot(value, both)];
          },
          [...writeThrown(true), writeSlot(value, error)],
        ),
      ),
    close: () => whereThrown((pending) => [{ kind: "throw", value: pending, result: null, resultType: null }]),
    error: (result) => readSlot(value, result, CARRIER),
  };
}

/** Dispose of each of `resources`, from the last one added, in `completion`. */
function disposeEach(b: ObjectStaticBuilders, resources: IrValueId, completion: PendingThrow): IrInstr[] {
  const next = b.slot("resource to dispose", VALUE);
  const [current, last, more, disposed, tail] = Array.from({ length: 5 }, b.fresh);
  const [method, self, previous] = [RESOURCE.method, RESOURCE.self, RESOURCE.previous].map((index) =>
    argumentOf(b, disposed, index),
  ) as [ReturnType<typeof argumentOf>, ReturnType<typeof argumentOf>, ReturnType<typeof argumentOf>];
  return [
    writeSlot(next, resources),
    {
      kind: "while.loop",
      cond: [
        readSlot(next, current, CARRIER),
        { kind: "unary", op: "ref.is_null", rand: current, result: last, resultType: BOOLEAN },
        { kind: "unary", op: "i32.eqz", rand: last, result: more, resultType: BOOLEAN },
      ],
      condValue: more,
      body: [
        readSlot(next, disposed, CARRIER),
        ...method.instrs,
        ...self.instrs,
        ...previous.instrs,
        writeSlot(next, previous.value),
        noResources(tail),
        completion.run(callSpliced(b, method.value, self.value, disposed, RESOURCE.arguments, tail, b.fresh())),
      ],
      result: null,
      resultType: null,
    },
  ];
}

/** DisposeResources(`resources`, NormalCompletion): what the disposals throw is thrown. */
export function disposeResources(b: ObjectStaticBuilders, resources: IrValueId): IrInstr[] {
  const completion = pendingThrow(b);
  return [...completion.open(), ...disposeEach(b, resources, completion), ...completion.close()];
}

/** `(resources, value)`: `addResource` of `value`, whose answer is the resources with its own. */
const resourceAdd =
  (addResource: AddResource) =>
  (b: ObjectStaticBuilders, instr: Call): IrInstr[] => {
    const [resources, value] = instr.args as [IrValueId, IrValueId];
    const all = b.slot("resources", VALUE);
    const add = (resource: ResourceOn): IrInstr[] => {
      const added = b.fresh();
      return [...resource(resources, added), writeSlot(all, added)];
    };
    return [writeSlot(all, resources), ...addResource(b, instr, value, add), readSlot(all, instr.result!, CARRIER)];
  };

/** `IR_DYN_RESOURCE_ADD(resources, value)`. */
export const dynamicResourceAdd = resourceAdd(addDisposableResource);

/** `IR_DYN_ASYNC_RESOURCE_ADD(resources, value)`. */
export const dynamicAsyncResourceAdd = resourceAdd(addAsyncDisposableResource);

/** `IR_DYN_SUPPRESSED_ERROR(error, suppressed)`: a new SuppressedError of both. */
export const dynamicSuppressedError = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  suppressedError(b, instr.args[0]!, instr.args[1]!, instr.result!);

/** `IR_DYN_RESOURCES_DISPOSE(resources)`: DisposeResources of a normal completion. */
export const dynamicResourcesDispose = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  disposeResources(b, instr.args[0]!);

/** `IR_DYN_RESOURCES_DISPOSE_THROW(resources, error)`: DisposeResources of a throw completion; its error answers. */
export function dynamicResourcesDisposeThrow(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [resources, error] = instr.args as [IrValueId, IrValueId];
  const completion = pendingThrow(b);
  return [...completion.open(error), ...disposeEach(b, resources, completion), completion.error(instr.result!)];
}
