// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8386) What a program makes of an async generator function: the function's object and each call's generator object. */
import {
  ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID,
  ASYNC_GENERATOR_PROTOTYPE_ID,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { GENERATOR_STATE, fields } from "./dynamic-async-generator-queue.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, vectorOf } from "./dynamic-realm-calls.js";
import { IS_OBJECT, article, isOrdinaryObject } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * `IR_DYN_ASYNC_GENERATOR_START(function, coroutine)`: the suspended async generator over `coroutine`
 * (OrdinaryCreateFromConstructor, §15.6.2 step 3): its [[Prototype]] is the function's `prototype` where that is an
 * ordinary object, %AsyncGeneratorPrototype% where it is no object; another kind of object is the run-time abort.
 */
export function asyncGeneratorStart(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [fn, coroutine] = instr.args as [IrValueId, IrValueId];
  const f = fields(b, instr);
  const [none, record, prototype, generator] = Array.from({ length: 4 }, b.fresh);
  const state = f.boxed(GENERATOR_STATE.suspendedStart);
  const read = getNamed(b, fn, "prototype", prototype);
  return [
    ...state.instrs,
    f.nothing(none),
    ...vectorOf(b, [coroutine, state.value, none, none], record),
    realmCall("js.object.create-async-generator", [record], generator),
    ...read.instrs,
    read.get,
    ...b.kindChain(
      instr,
      prototype,
      b.fresh(),
      (kind, r) => {
        if (IS_OBJECT[kind] && !isOrdinaryObject(kind))
          return b.abort(instr, `an async generator whose prototype is ${article(kind)}`, r);
        return [
          ...(IS_OBJECT[kind] ? [realmCall("js.object.set-prototype-link", [generator, prototype])] : []),
          b.intrinsic(instr, "js.value.undefined", [], r),
        ];
      },
      b.admitted,
      CARRIER,
    ),
    carried(generator, instr.result!),
  ];
}

/**
 * `IR_DYN_ASYNC_GENERATOR_FUNCTION(function)`: InstantiateAsyncGeneratorFunctionObject (§15.6.3) of a function object
 * made as a sync generator's: its `prototype` inherits %AsyncGeneratorPrototype% and the function itself
 * %AsyncGeneratorFunction.prototype%.
 */
export function asyncGeneratorFunction(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [fn] = instr.args as [IrValueId];
  const [prototype, generatorPrototype, functionPrototype] = Array.from({ length: 3 }, b.fresh);
  const read = getNamed(b, fn, "prototype", prototype);
  return [
    ...read.instrs,
    read.get,
    ...b.realmIntrinsic(ASYNC_GENERATOR_PROTOTYPE_ID, generatorPrototype),
    realmCall("js.object.set-prototype-link", [prototype, generatorPrototype]),
    ...b.realmIntrinsic(ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID, functionPrototype),
    realmCall("js.object.link-constructor-heritage", [fn, functionPrototype]),
  ];
}
