// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * §25.5.1 JSON.parse. The realm parses the text (`js.object.json-parse`); (#9137) the walk with a reviver
 * (InternalizeJSONProperty) is a function of the program, `JSON_REVIVE_HELPER`, since a reviver can put any object into
 * the result: a proxy's traps are the program's to call. The realm answers that walk a parse record of the text
 * (`JSON_RECORD`), which knows the source text of each primitive the reviver has not replaced.
 */
import { JSON_RECORD, JSON_RESULT } from "../../shared/contracts/json-parse-record.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, Call } from "./builtin-method-algorithms.js";
import { createDataProperty, lengthOfArrayLike } from "./dynamic-array-like.js";
import { isArrayValue } from "./dynamic-array-species.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { indexKey } from "./dynamic-index-operations.js";
import type { ProxyArms } from "./dynamic-member-access.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { ownPropertyKeys, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { newDataProperty } from "./dynamic-ordinary-set.js";
import {
  attempt,
  callbackCall,
  createDataProperties,
  dataObject,
  namedKey,
  operand,
  realmCall,
} from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachKey } from "./own-key-loop.js";
import { withProxies } from "./proxy-dispatch.js";
import { sharedCall } from "./shared-function-family.js";
import { stringObjectOwnsIndex } from "./string-own-properties.js";
import { JSON_REVIVE_HELPER } from "./to-primitive-variants.js";
import { defineTypedArrayElement, whereTypedArrayElement } from "./typed-array-element-keys.js";

const noRecord: Arm = (r) => [{ kind: "const", value: { kind: "null", ty: CARRIER }, result: r, resultType: CARRIER }];

const recordField = (
  b: ObjectStaticBuilders,
  record: IrValueId,
  field: keyof typeof JSON_RECORD,
  result: IrValueId,
): IrInstr[] => b.selectorCall("js.object.json-record", [record], JSON_RECORD[field], result);

/** JSON.parse(text, reviver). */
export function jsonParse(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const [source, reviver] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
  const callable = b.callable(instr, reviver.value);
  const [text, boxedText] = [b.fresh(), b.fresh()];
  const parsed = (kind: keyof typeof JSON_RESULT, r: IrValueId) =>
    b.selectorCall("js.object.json-parse", [boxedText], JSON_RESULT[kind], r);
  const revived: Arm = (r) => {
    const [record, value, root] = [b.fresh(), b.fresh(), b.fresh()];
    const key = namedKey(b, "");
    return [
      ...parsed("record", record),
      ...recordField(b, record, "value", value),
      ...dataObject(b, [["", value]], root),
      ...key.instrs,
      sharedCall(instr, JSON_REVIVE_HELPER, [root, key.key, record, reviver.value], r, CARRIER),
    ];
  };
  return [
    ...source.instrs,
    ...reviver.instrs,
    ...b.stringOf(instr, source.value, text),
    carried(text, boxedText),
    ...callable.instrs,
    b.branch(callable.cond, revived, (r) => parsed("value", r), result, CARRIER),
  ];
}

/** CreateDataProperty(`object`, `key`, `value`) (§7.3.5) of the reviver's answer, into a Boolean nothing asks. */
function storeRevived(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const described = (define: (attributes: IrValueId) => Arm): Arm => {
    const attributes = b.fresh();
    b.kinds.learn(attributes, ["object"]);
    return (r) => [...newDataProperty(b, instr, value, attributes), ...define(attributes)(r)];
  };
  const refuse: Arm = (r) => [booleanConst(false, r)];
  // The realm's define of an ordinary object runs no program code, so all it can throw is its refusal. It does not know
  // the characters of a String object, which refuse too.
  const onObject = (target: IrValueId): Arm => {
    const define: Arm = (r) => [
      attempt(b, "refused define", createDataProperty(b, target, key, value), () => []),
      booleanConst(true, r),
    ];
    if (!b.program.objects.mayHoldStringObjects) return define;
    return (r) => {
      const character = b.fresh();
      return [
        ...stringObjectOwnsIndex(b, instr, target, key, character),
        b.branch(character, refuse, define, r, BOOLEAN),
      ];
    };
  };
  // The realm has no such define of a function: its [[Set]], below an object that holds nothing, is one but for a
  // configurable property that is an accessor or read-only.
  const onFunction =
    (target: IrValueId): Arm =>
    (r) => {
      const [nothing, set] = [b.fresh(), b.fresh()];
      const refused: Arm = (s) => {
        const configurable = b.fresh();
        return [
          realmCall("js.object.delete", [target, key], configurable),
          b.branch(
            configurable,
            (t) =>
              b.abortAs(instr, "JSON.parse's reviver over an accessor or read-only property of a function", t, BOOLEAN),
            refuse,
            s,
            BOOLEAN,
          ),
        ];
      };
      return [
        realmCall("js.object.create-null", [], nothing),
        realmCall("js.object.set", [nothing, key, value, target], set),
        b.branch(set, (s) => [booleanConst(true, s)], refused, r, BOOLEAN),
      ];
    };
  const onOrdinary = (target: IrValueId): Arm => {
    const element = () => described((attributes) => defineTypedArrayElement(target, key, attributes));
    const named: Arm = (r) =>
      b.splitKinds(
        instr,
        target,
        (kind) => kind === "function",
        onFunction(target),
        () => onObject(target),
        r,
        BOOLEAN,
      );
    return whereTypedArrayElement(b, target, { key, known: undefined }, element, named, BOOLEAN);
  };
  const onProxy = (proxies: ProxyArms, proxy: IrValueId): Arm =>
    described((attributes) => (r) => proxies.internal(instr, "defineProperty", proxy, [key, attributes, "answer"], r));
  return withProxies(b, instr, object, onProxy, onOrdinary, BOOLEAN)(b.fresh());
}

/** The body of `JSON_REVIVE_HELPER`: InternalizeJSONProperty(holder, key, reviver) with the property's parse record. */
export function sharedJsonRevive(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [holder, key, record, reviver] = instr.args as [IrValueId, IrValueId, IrValueId, IrValueId];
  const [value, context, children, array] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  /** Where `record` is of the value the holder still has: the records of its children, else its source text. */
  const recorded: Arm = (r) => {
    const [original, same] = [b.fresh(), b.fresh()];
    const current: Arm = (s) => {
      const [held, primitive, source] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        ...recordField(b, record, "children", held),
        ...b.kindTest(instr, "null", held, primitive, BOOLEAN),
        statementIf(primitive, [
          ...recordField(b, record, "source", source),
          ...createDataProperties(b, context, [["source", source]]),
        ]),
        carried(held, s),
      ];
    };
    return [
      ...recordField(b, record, "value", original),
      realmCall("js.object.same-value", [original, value], same),
      b.branch(same, current, noRecord, r, CARRIER),
    ];
  };
  const visit = (name: IrValueId): IrInstr[] => {
    const [none, child, revived, absent] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    // The records are the parser's own object without a prototype.
    const childRecord: Arm = (r) => {
      const [found, missing] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.get", [children, name, children], found),
        ...b.kindTest(instr, "undefined", found, missing),
        b.branch(missing, noRecord, (s) => [carried(found, s)], r, CARRIER),
      ];
    };
    return [
      ...b.kindTest(instr, "null", children, none, BOOLEAN),
      b.branch(none, noRecord, childRecord, child, CARRIER),
      sharedCall(instr, JSON_REVIVE_HELPER, [value, name, child, reviver], revived, CARRIER),
      ...b.kindTest(instr, "undefined", revived, absent),
      statementIf(
        absent,
        [objectOperation(b, "delete", [value, name], b.fresh())],
        storeRevived(b, instr, value, name, revived),
      ),
    ];
  };
  const elements = (): IrInstr[] => {
    const [length, zero] = [b.fresh(), b.fresh()];
    return [
      ...lengthOfArrayLike(b, instr, value, length).instrs,
      numberConst(0, zero),
      ...indexLoop(b, "json index", zero, length, (index) => {
        const name = b.fresh();
        return [...indexKey(b, index, name), ...visit(name)];
      }),
    ];
  };
  const names = ownPropertyKeys(b, instr, value, "js.object.own-enumerable-names");
  const isObject = b.holds(instr, value, objectKinds(b.admitted));
  const none = b.fresh();
  return [
    objectOperation(b, "get", [holder, key, holder], value),
    realmCall("js.object.create-default", [], context),
    ...b.kindTest(instr, "null", record, none, BOOLEAN),
    b.branch(none, noRecord, recorded, children, CARRIER),
    ...isObject.instrs,
    statementIf(isObject.cond, [
      ...isArrayValue(b, instr, value, array),
      statementIf(array, elements(), forEachKey(b, instr, "json key", names, visit)),
    ]),
    ...callbackCall(b, instr, "JSON.parse", reviver, holder, [key, value, context], instr.result!),
  ];
}
