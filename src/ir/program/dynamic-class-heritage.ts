// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8167) The dynamic-value legalization of a derived class's steps over the program's values (`class-values.ts`,
 * `derived-constructors.ts`): ClassDefinitionEvaluation's heritage (§15.7.14 step 8), SuperCall's [[Construct]] of
 * the parent (§13.3.7.1 steps 3–6) and the check of a derived constructor's completion value, written with `new`'s
 * chains (`dynamic-function-operations.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { IR_CLOSURE_APPLY_ARGUMENTS, IR_CLOSURE_PUBLISH_CONSTRUCT } from "../core/closure-invocation-callables.js";
import { closureCall, realmCall } from "./dynamic-realm-calls.js";
import { CARRIER, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, article, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import {
  getPrototype,
  throwing,
  whereConstructor,
  whereFunction,
  whereSourceClosure,
  type FunctionOperationBuilders,
} from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The realm's `Object`, the one built-in parent whose [[Construct]] for a derived new.target is the new object. */
const OBJECT_ID = "%Object%";

const undefinedInto = (b: FunctionOperationBuilders, instr: IrInstr) => (r: IrValueId) =>
  b.intrinsic(instr, "js.value.undefined", [], r);

/**
 * `LITERAL_PROTOTYPE_HELPER(object, value)`: `__proto__: value` of an object literal (§13.2.5.5 step 7), whose fresh
 * `object` links to an object or null; any other value changes nothing. A `value` that is an object but no ordinary one
 * is the run-time abort, as for a class.
 */
export function literalPrototypeLink(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [object, value] = instr.args as readonly [IrValueId, IrValueId];
  const f = b.functionOperations;
  return f.kindChain(
    instr,
    value,
    instr.result!,
    (kind, r) => {
      if (IS_OBJECT[kind] && !isOrdinaryObject(kind))
        return f.abort(instr, `an object literal whose __proto__ is ${article(kind)}`, r);
      const links = kind === "null" || isOrdinaryObject(kind);
      return [
        ...(links ? [realmCall("js.object.set-prototype-link", [object, value])] : []),
        undefinedInto(f, instr)(r),
      ];
    },
    f.kinds.kindsOf(value),
    CARRIER,
  );
}

/**
 * `__ir_class_heritage(heritage, prototype, constructor)`: steps 8.b–8.h for the evaluated `heritage`, then the links
 * of the class's fresh `prototype` object to protoParent and of its `constructor` to constructorParent (step 13).
 * `null` links the prototype to null and leaves the constructor's [[Prototype]] Function.prototype; otherwise
 * IsConstructor(heritage), else a TypeError, and its `prototype` must be an object or null, else a TypeError, and the
 * constructor links to the heritage. A protoParent that is an object but no ordinary one (a function, an exotic object)
 * is the run-time abort: the realm links an ordinary object only.
 */
export function classHeritageAlgorithm(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const f = b.functionOperations;
  const [heritage, prototype, classConstructor] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  const linked = (parent: IrValueId, constructorParent?: IrValueId) => (r: IrValueId) => [
    realmCall("js.object.set-prototype-link", [prototype, parent]),
    ...(constructorParent
      ? [realmCall("js.object.link-constructor-heritage", [classConstructor, constructorParent])]
      : []),
    undefinedInto(f, instr)(r),
  ];
  const link = (parent: IrValueId) => (kind: CarrierKind, r: IrValueId) => {
    if (kind === "null" || isOrdinaryObject(kind)) return linked(parent, heritage)(r);
    if (IS_OBJECT[kind]) return f.abort(instr, `a class heritage whose prototype is ${article(kind)}`, r);
    return throwing(f, "Class extends value does not have valid prototype property", undefinedInto(f, instr))(r);
  };
  const isConstructor: Arm = (r) => {
    const parent = f.fresh();
    return [...getPrototype(f, heritage, parent), ...f.kindChain(instr, parent, r, link(parent), f.admitted, CARRIER)];
  };
  const notConstructor = throwing(f, "Class extends value is not a constructor or null", undefinedInto(f, instr));
  return f.kindChain(
    instr,
    heritage,
    instr.result!,
    (kind, r) =>
      kind === "null"
        ? linked(heritage)(r)
        : kind === "function"
          ? whereConstructor(f, instr, heritage, isConstructor, notConstructor)(r)
          : notConstructor(r),
    f.kinds.kindsOf(heritage),
    CARRIER,
  );
}

/**
 * `__ir_super_construct(parent, receiver, arguments)`: Construct(parent, arguments, new.target) of a derived
 * constructor's `super(…)`, whose new object is `receiver`, the one its own [[Construct]] made from new.target's
 * `prototype` (OrdinaryCreateFromConstructor reads only that, and a class's `prototype` is fixed). A source parent's
 * body runs with `receiver` as `this` (after the record its class trampoline takes), and an object result replaces it;
 * `Object` answers `receiver` itself; any other built-in parent is the run-time abort. A parent that is no function
 * (a class that `extends null`) is a TypeError.
 */
export function superConstruct(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const f = b.functionOperations;
  const [parent, receiver, list] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  f.kinds.learn(instr.result!, f.objects);
  const source: Arm = (r) => {
    const answer = f.fresh();
    const isObject = f.holds(instr, answer, f.objects);
    return [
      closureCall(IR_CLOSURE_PUBLISH_CONSTRUCT, [parent], null),
      closureCall(IR_CLOSURE_APPLY_ARGUMENTS, [parent, receiver, list], answer),
      ...isObject.instrs,
      f.branch(
        isObject.cond,
        (s) => [carried(answer, s)],
        (s) => [carried(receiver, s)],
        r,
        CARRIER,
      ),
    ];
  };
  const builtin = builtinMethodChain(
    f,
    [() => identityTest(f, instr, OBJECT_ID, parent, (s) => [carried(receiver, s)])],
    (s) => f.abort(instr, "super() of a realm built-in constructor other than Object", s),
    CARRIER,
  );
  const notConstructor = throwing(f, "Super constructor is not a constructor", undefinedInto(f, instr));
  return whereFunction(f, instr, parent, whereSourceClosure(f, parent, source, builtin), notConstructor)(instr.result!);
}

/**
 * `__ir_derived_result(result)`: the check of a derived constructor's completion value (§10.2.2 steps 10–11): an
 * object or `undefined` is answered, and the front end answers `this` for `undefined`; any other value is a TypeError.
 */
export function derivedResult(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const f = b.functionOperations;
  const [result] = instr.args as readonly [IrValueId];
  return f.kindChain(
    instr,
    result,
    instr.result!,
    (kind, r) =>
      IS_OBJECT[kind] || kind === "undefined"
        ? [carried(result, r)]
        : throwing(f, "Derived constructors may only return object or undefined", undefinedInto(f, instr))(r),
    f.kinds.kindsOf(result),
    CARRIER,
  );
}
