// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The [[Construct]] of a realm built-in with a newTarget of its own: (#8441) SuperCall of a built-in parent (§13.3.7.1)
 * and (#8593) `Reflect.construct` (§28.1.2), as which (#9280) a proxy
 * passes its own on (§10.5.13), and (#9097) `new` of a bound built-in (§10.4.1.2). Each is the
 * construction the built-in's family writes for its own `new` (`dynamic-realm-construction.ts`), whose object takes its
 * [[Prototype]] from newTarget (GetPrototypeFromConstructor, §10.1.14).
 *
 * They differ in when that prototype is read ({@link Operands}). `super(…)` has it already: a class's `prototype` is
 * fixed, so reading it early runs no program code. `Reflect.construct` reads it off newTarget, where it may be an accessor, so each
 * family reads it at its specification's step.
 *
 * Only `Reflect.construct` passes a derived constructor a newTarget that is no class, whose `prototype` may be no
 * object. The new object then has %Object.prototype%, where the built-in's own prototype is due
 * ({@link unlessDefaultPrototype}).
 */
import { ITERATOR_ID } from "../../shared/contracts/iterator-members.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  ITERATOR_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_ID,
  isTypedArrayFamily,
  realmConstructorId,
  type NamedConstructor,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import { defaultPrototype } from "./default-prototype-family.js";
import { abstractConstructorTest, reachesTypedArrayConstructor } from "./dynamic-abstract-constructors.js";
import { argumentArray } from "./dynamic-array-like.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { dateOfArguments } from "./dynamic-date.js";
import type { ListConstruct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  argumentCount,
  argumentOf,
  realmCall,
  type Allocation,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { REALM_CODE_ARGUMENTS, realmFunctionConstructors, realmFunctionTest } from "./dynamic-realm-code.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { FUNCTION_LINK, OBJECT_LINK, type PrototypeLink } from "./dynamic-set-prototype.js";
import { typedArrayConstructorTest } from "./dynamic-typed-array.js";
import { heldElementConstructors } from "./dynamic-typed-array-content.js";
import { booleanConst, type Arm } from "./dynamic-value-chains.js";
import {
  IS_OBJECT,
  crossesRealms,
  holdsFamily,
  isOrdinaryObject,
  reachesIteratorConstructor,
} from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanOf, carried, numberConst } from "./dynamic-value-types.js";
import { withProxies } from "./proxy-dispatch.js";

/**
 * The operands of a `super(…)`: the parent, the new object's prototype by new.target, the argument vector, and in a
 * program that makes realms new.target, whose realm's %Object.prototype% an object without a prototype by it has.
 */
export interface SuperOperands {
  readonly instr: IrInstr;
  readonly parent: IrValueId;
  readonly prototype: IrValueId;
  readonly list: IrValueId;
  readonly newTarget?: IrValueId;
}

/** GetPrototypeFromConstructor's read, and the link of a new object to what it read. */
interface PrototypeRead {
  readonly instrs: IrInstr[];
  readonly link: (object: IrValueId) => IrInstr[];
}

/** The prototype a construction falls back to, of `newTarget`'s realm (`default-prototype-family.ts`). */
type DefaultPrototype = (newTarget: IrValueId) => Arm;

/** One construction: the built-in, its argument vector, and where newTarget's prototype is found. */
interface Operands {
  readonly instr: IrInstr;
  readonly callee: IrValueId;
  readonly list: IrValueId;
  readonly prototype: (byDefault: DefaultPrototype, link?: PrototypeLink) => PrototypeRead;
  /** Absent for a `super(…)`, whose newTarget is another constructor than the built-in. */
  readonly newTarget?: IrValueId;
  /** `Object`'s object (§20.1.1.1): `intrinsic`, `Object(value)`'s, only where newTarget is `Object` itself. */
  readonly object: (intrinsic: Arm) => Arm;
}

const OBJECT = realmConstructorId("Object") as ConcreteConstructor;

/** A constructor whose own construction makes the object. %Iterator%'s makes none for itself (`iteratorConstruct`). */
type ConcreteConstructor = Exclude<NamedConstructor, { readonly family: "iterator" }>;
/** What "the program names" below: `ProgramObjects.newTargetConstructors`. */
const namedConstructors = (b: ObjectStaticBuilders): ConcreteConstructor[] =>
  [...(b.program.objects.newTargetConstructors ?? [])].filter((ctor) => ctor.family !== "iterator");

/**
 * Whether `callee` is a TypedArray constructor, and its object with the [[Prototype]] `prototype` finds; (#9311) or
 * %TypedArray%, whose [[Construct]] throws for every newTarget.
 */
const typedArrayTests = (
  b: ObjectStaticBuilders,
  { instr, callee, list, prototype }: Operands,
  answer: (construct: Arm) => Arm = (construct) => construct,
): (() => BuiltinMethodTest)[] => [
  () =>
    typedArrayConstructorTest(b, instr, callee, (construct) =>
      answer(
        withArguments(b, list, 3, (args) =>
          construct(
            args,
            beforeAll(() => prototype(typedArrayDefault(b, instr, callee))),
          ),
        ),
      ),
    ),
  ...(reachesTypedArrayConstructor(b.program) ? [() => abstractConstructorTest(b, instr, "TypedArray", callee)] : []),
];

/** Whether `callee` is a constructor of functions (`known`, where it is given), and the function it makes. */
const functionTests = (
  b: ObjectStaticBuilders,
  { instr, callee, list, prototype }: Operands,
  known?: string,
): (() => BuiltinMethodTest)[] =>
  realmFunctionConstructors(b.program)
    .filter(({ id }) => (known ?? id) === id)
    .map(({ id, prototype: byDefault }) => () => {
      // The function is made before newTarget's `prototype` is read (§20.2.1.1.1 CreateDynamicFunction).
      const linked = () => prototype(ofRealm(instr, byDefault), FUNCTION_LINK);
      const texts = REALM_CODE_ARGUMENTS.map((_, index) => argumentOf(b, list, index));
      const args = texts.map(({ value }) => value);
      return realmFunctionTest(b, { instr, callee, args, argumentVector: list }, id, (make) =>
        afterAll(linked)((r) => [...texts.flatMap(({ instrs }) => instrs), ...make(r)]),
      );
    });

/** Whether a `super(…)` may run a realm constructor: one of the {@link namedConstructors}, or a TypedArray's. */
export const mayExtendBuiltin = ({ program }: ObjectStaticBuilders): boolean =>
  program.objects.newTargetConstructors !== undefined || holdsFamily(program, "typedArray");

/** The parents' identity tests of a `super(…)`. */
export function builtinSuperTests(b: ObjectStaticBuilders, superOperands: SuperOperands): (() => BuiltinMethodTest)[] {
  const { instr, parent, prototype, list } = superOperands;
  const heir: Arm = (r) => [realmCall("js.object.create-with-prototype", [prototype], r)];
  const operands: Operands = {
    instr,
    callee: parent,
    list,
    prototype: (_byDefault, link = OBJECT_LINK) => ({
      instrs: [],
      link: (object) => linkTo(b, instr, link, object, prototype),
    }),
    object: () => heir,
  };
  const withOwnPrototype = (construct: Arm): Arm => unlessDefaultPrototype(b, superOperands, construct);
  const ownPrototype = (id: string, construct: Arm) => identityTest(b, instr, id, parent, withOwnPrototype(construct));
  return [
    () => identityTest(b, instr, OBJECT.id, parent, constructed(b, operands, OBJECT)),
    ...namedConstructors(b)
      .filter(({ id }) => id !== OBJECT.id)
      .map((ctor) => () => ownPrototype(ctor.id, constructed(b, operands, ctor))),
    ...(reachesIteratorConstructor(b.program) ? [() => ownPrototype(ITERATOR_ID, heir)] : []),
    ...(holdsFamily(b.program, "typedArray") ? typedArrayTests(b, operands, withOwnPrototype) : []),
    ...functionTests(b, operands),
  ];
}

/**
 * `construct` where the new object's prototype is not %Object.prototype%, else the abort: it does not tell a
 * new.target whose `prototype` is %Object.prototype% from one whose `prototype` is no object.
 */
function unlessDefaultPrototype(
  b: ObjectStaticBuilders,
  { instr, prototype, newTarget }: SuperOperands,
  construct: Arm,
): Arm {
  return (r) => {
    const reason = "super() of a realm built-in constructor whose new.target gives the new object Object.prototype";
    const [root, isDefault] = [b.fresh(), b.fresh()];
    return [
      ...(newTarget === undefined
        ? b.realmIntrinsic(OBJECT_PROTOTYPE_ID, root)
        : ofRealm(instr, OBJECT_PROTOTYPE_ID)(newTarget)(root)),
      b.intrinsic(instr, "js.value.strict_eq", [prototype, root], isDefault),
      b.branch(isDefault, (s) => b.abort(instr, reason, s), construct, r, CARRIER),
    ];
  };
}

/** (#8397) %Iterator%'s object for `newTarget`, by default an heir of %IteratorPrototype%; for itself the TypeError. */
function iteratorConstruct(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  newTarget: IrValueId,
  prototype: Operands["prototype"],
): Arm {
  const heir = beforeAll(() => prototype(ofRealm(instr, ITERATOR_PROTOTYPE_ID)))((r) => {
    const root = b.fresh();
    return [...b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, root), realmCall("js.object.create-with-prototype", [root], r)];
  });
  const itself = () => abstractConstructorTest(b, instr, "Iterator", newTarget);
  return builtinMethodChain(b, [itself], heir, CARRIER);
}

/**
 * (#8593) The [[Construct]] of a built-in target of `Reflect.construct` (#9280) of a proxy without a trap or (#9097) of
 * a bound function: a TypedArray constructor, which any value may be, or one the program names; only `known` where the
 * call spells its target.
 */
export const constructBuiltin =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    known: RealmConstructor | undefined,
    readPrototype: (newTarget: IrValueId) => Arm,
  ): ListConstruct =>
  (callee, list, newTarget) => {
    const prototype = (byDefault: DefaultPrototype, link = OBJECT_LINK): PrototypeRead =>
      prototypeOf(b, instr, readPrototype(newTarget), byDefault(newTarget), link);
    const object = (intrinsic: Arm): Arm => {
      const plain = beforeAll(() => prototype(ofRealm(instr, OBJECT_PROTOTYPE_ID)))((r) => [
        realmCall("js.object.create-default", [], r),
      ]);
      return builtinMethodChain(b, [() => identityTest(b, instr, OBJECT.id, newTarget, intrinsic)], plain, CARRIER);
    };
    const operands: Operands = { instr, callee, list, prototype, newTarget, object };
    const mayBeTypedArray =
      holdsFamily(b.program, "typedArray") && (known === undefined || isTypedArrayFamily(known.family));
    const named = namedConstructors(b)
      .filter((ctor) => (known ?? ctor).id === ctor.id)
      .map((ctor) => () => identityTest(b, instr, ctor.id, callee, constructed(b, operands, ctor)));
    const iterator =
      (known === undefined || known.family === "iterator") && reachesIteratorConstructor(b.program)
        ? [() => identityTest(b, instr, ITERATOR_ID, callee, iteratorConstruct(b, instr, newTarget, prototype))]
        : [];
    const functions = functionTests(b, operands, known?.id);
    return builtinMethodChain(
      b,
      [...(mayBeTypedArray ? typedArrayTests(b, operands) : []), ...named, ...iterator, ...functions],
      (r) => b.abort(instr, "[[Construct]] of a built-in target", r),
      CARRIER,
    );
  };

/** The default prototype `id`. */
const ofRealm =
  (instr: IrInstr, id: string): DefaultPrototype =>
  (newTarget) =>
  (r) => [defaultPrototype(instr, id, newTarget, r)];

/** The default prototype of the TypedArray constructor `callee`. */
const typedArrayDefault =
  (b: ObjectStaticBuilders, instr: IrInstr, callee: IrValueId): DefaultPrototype =>
  (newTarget) =>
    builtinMethodChain(
      b,
      heldElementConstructors(b.program).map(
        (name) => () => identityTest(b, instr, `%${name}%`, callee, ofRealm(instr, prototypeIdOf(name))(newTarget)),
      ),
      (r) => b.abort(instr, "default prototype of an unknown TypedArray constructor", r),
      CARRIER,
    );

const prototypeIdOf = (name: string): string => `%${name}.prototype%`;

/** Links the new `object` to `prototype`. (#10218) A function that QuickJS made is a proxy, which takes it by its trap. */
function linkTo(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { store, holdsFunction }: PrototypeLink,
  object: IrValueId,
  prototype: IrValueId,
): IrInstr[] {
  const stored = realmCall(store, [object, prototype]);
  if (!holdsFunction) return [stored];
  return withProxies(
    b,
    instr,
    object,
    (proxies, proxy) => (r) => proxies.internal(instr, "setPrototypeOf", proxy, [prototype], r),
    () => (r) => [stored, booleanConst(true, r)],
    BOOLEAN,
  )(b.fresh());
}

/**
 * newTarget's `prototype`, which `read` finds; where that is no object, an object made before it keeps the built-in's
 * own, unless (#8781) newTarget may be another realm's function: then it takes `byDefault`, that realm's.
 */
function prototypeOf(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  read: Arm,
  byDefault: Arm,
  link: PrototypeLink,
): PrototypeRead {
  const prototype = b.fresh();
  const linkDefault =
    (object: IrValueId): Arm =>
    (r) => {
      if (!crossesRealms(b.program)) return [carried(object, r)];
      const own = b.fresh();
      return [...byDefault(own), ...linkTo(b, instr, link, object, own), carried(object, r)];
    };
  return {
    instrs: read(prototype),
    link: (object) =>
      b.kindChain(
        instr,
        prototype,
        b.fresh(),
        (kind, r) => {
          if (isOrdinaryObject(kind) || (link.holdsFunction && kind === "function"))
            return [...linkTo(b, instr, link, object, prototype), carried(object, r)];
          return IS_OBJECT[kind]
            ? b.abort(instr, "exotic object as a newTarget's prototype", r)
            : linkDefault(object)(r);
        },
        b.functionOperations.admitted,
        CARRIER,
      ),
  };
}

/** The allocation that reads newTarget's `prototype` before all of `make`. */
const beforeAll =
  (prototype: () => PrototypeRead): Allocation =>
  (make) =>
  (r) => {
    const { instrs, link } = prototype();
    return [...instrs, ...make(r), ...link(r)];
  };

/** The allocation that reads it after all of `make`, whose steps before the allocation convert the arguments. */
const afterAll =
  (prototype: () => PrototypeRead): Allocation =>
  (make) =>
  (r) => {
    const { instrs, link } = prototype();
    return [...make(r), ...instrs, ...link(r)];
  };

/** (#9735) `allocate`, whose RegExp cannot be compiled again where newTarget is another than %RegExp%, `id`. */
const disowning =
  (b: ObjectStaticBuilders, { instr, newTarget }: Operands, id: string, allocate: Allocation): Allocation =>
  (make) =>
  (r) => {
    const made = b.fresh();
    const disowned: Arm = (s) => [realmCall("js.object.regexp-disown", [made], s)];
    const own = () => identityTest(b, instr, id, newTarget!, (s) => [carried(made, s)]);
    return [
      ...allocate(make)(made),
      ...(newTarget === undefined ? disowned : builtinMethodChain(b, [own], disowned, CARRIER))(r),
    ];
  };

/** `then` over the first `count` arguments of the vector `list`. A missing one reads as `undefined`. */
const withArguments =
  (b: ObjectStaticBuilders, list: IrValueId, count: number, then: (args: readonly IrValueId[]) => Arm): Arm =>
  (r) => {
    const read = Array.from({ length: count }, (_, index) => argumentOf(b, list, index));
    return [...read.flatMap(({ instrs }) => instrs), ...then(read.map(({ value }) => value))(r)];
  };

/** `ctor`'s object with the [[Prototype]] of newTarget, read at the step its specification reads it. */
function constructed(b: ObjectStaticBuilders, operands: Operands, ctor: ConcreteConstructor): Arm {
  const { instr, callee, list, prototype } = operands;
  const construction = (result: IrValueId): RealmConstruction => ({
    kind: "dyn.construct",
    callee,
    args: [],
    result,
    resultType: CARRIER,
    ...(instr.site === undefined ? {} : { site: instr.site }),
  });
  const over = (count: number, allocate?: Allocation): Arm =>
    withArguments(b, list, count, (args) => (r) => dynamicRealmConstruction(b, construction(r), ctor, args, allocate));
  /** Only a constructor that tells a missing argument from `undefined` asks the count. */
  const wherePassed =
    (count: number, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      const [passed, wanted, test] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        argumentCount(list, passed),
        numberConst(count, wanted),
        booleanOf("f64.eq", passed, wanted, test),
        b.branch(test, then, otherwise, r, CARRIER),
      ];
    };
  const read = () => prototype(ofRealm(instr, prototypeIdOf(ctor.name)));
  const [first, last] = [beforeAll(read), afterAll(read)];
  switch (ctor.family) {
    case "object":
      return operands.object(over(1));
    case "wrapper":
      return last(wherePassed(0, over(0), over(1)));
    case "date":
      return last(
        wherePassed(
          0,
          over(0),
          wherePassed(1, over(1), (r) => dateOfArguments(b, { instr, args: [], argumentVector: list }, r)),
        ),
      );
    case "array":
      return first(wherePassed(1, over(1), (r) => argumentArray(b, list, undefined, r)));
    case "error":
      return first(over(3));
    case "buffer":
    case "sharedBuffer":
    case "collection":
    case "promise":
      return over(3, first);
    case "regexp":
      return over(3, b.program.objects.recompilesRegExp ? disowning(b, operands, ctor.id, first) : first);
    case "weakHolder":
      return last(over(1));
    // Their `new` throws the TypeError.
    case "symbol":
    case "bigint":
      return over(0);
    case "disposableStack":
    case "asyncDisposableStack":
      return first(over(0));
  }
}
