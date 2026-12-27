// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10141) The rows of the operations on objects, functions and variables, and what their readers make of them. */
import { expect, it } from "vitest";
import { INSTRUCTION_KINDS, operandFields, type IrInstrKind } from "../src/ir/core/instruction-fields.js";
import type { EXTERN_OPERATIONS, OBJECT_OPERATIONS } from "../src/ir/core/operations/objects.js";
import type { GLOBAL_OPERATIONS, SLOT_OPERATIONS } from "../src/ir/core/operations/variables.js";
import { irSupportRef, type IrType, type IrTypeRef } from "../src/ir/core/types.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { describeRows, OF_KIND, problems, sample } from "./helpers/operation-rows.js";

const { f64, i32, string } = OF_KIND;
const unit = (name: string) => ({ kind: "func", name, binding: { kind: "unit", unitId: name } });
const global = {
  target: { kind: "global", name: "g", binding: { kind: "source", bindingId: "ir-binding:v1:global:g" } },
};
const POINT = {
  className: "Point",
  classId: "Point",
  fields: [],
  constructorParams: [f64],
  methods: [{ name: "m", params: [], target: unit("Point_m") }],
};
const PARSER = {
  kind: "fnctor-shape",
  sourceId: "s",
  constructorUnitId: "Parser",
  constructorName: "Parser",
  constructorTarget: unit("Parser"),
  reservedLayout: { kind: "type", name: "Parser", binding: { kind: "source", bindingId: "b" } },
  fields: [{ name: "a", ordinal: 0, type: f64 }],
  captures: [{ name: "c", ordinal: 0, type: string, hasTdzFlag: false }],
  userParamTypes: [f64],
  hiddenIdentity: true,
  constructorIdentity: { unitId: "Parser", paramIndex: 2 },
};
const WITHOUT_IDENTITY = { ...PARSER, hiddenIdentity: false };
const object = (name: string) => ({ kind: "object", shape: { fields: [{ name, type: f64 }] } }) as IrType;
const OF_OBJECT = { ...PARSER, userParamTypes: [object("a")] };
const parser = { kind: "fnctor", shape: PARSER } as unknown as IrType;
const inPoint = { shape: POINT, parentShape: POINT, methodName: "m", memberKind: "method", target: unit("Point_m") };
const inParser = { shape: PARSER, result: 9, resultType: parser };

const G = "source|22:ir-binding:v1:global:g";
const EVERY = "linear,bytecode,porffor";
const RUNS = "reads any; writes any";

describeRows<
  keyof (typeof GLOBAL_OPERATIONS & typeof SLOT_OPERATIONS & typeof OBJECT_OPERATIONS & typeof EXTERN_OPERATIONS)
>("#10141", {
  "global.get": [`reads global ${G}; ${EVERY}`, "-", global],
  "global.set": [`opaque; writes global ${G}; ${EVERY}`, "-,none", global],
  "slot.read": ["reads slot 0; linear,porffor", "-", { slotIndex: 0 }],
  "slot.write": ["carried; writes slot 0; linear,porffor", "-,none", { slotIndex: 0 }],
  "object.new": [`stored; creates; ${EVERY}`, "-,-", { shape: { fields: [{ name: "a", type: f64 }] } }],
  "object.get": [`read; reads field a; ${EVERY}`, "-,-", { name: "a" }],
  "object.set": [`write,stored; writes field a; ${EVERY}`, "-,-,none", { name: "a" }],
  "object.temporary": ["opaque; throws", "-,none"],
  "closure.new": ["captured; creates", "-,-", { captureFieldTypes: [f64] }],
  "closure.cap": ["read; reads capture", "-,-", { index: 0 }],
  "closure.call": [`opaque,opaque; ${RUNS}`, "-,-,-"],
  "refcell.new": ["stored; creates; linear", "-,-"],
  "refcell.get": ["read; reads cell; linear", "-,-"],
  "refcell.set": ["write,stored; writes cell; linear", "-,-,none"],
  "fnctor.new": [`opaque,opaque,opaque; ${RUNS}`, "-,-,-,-", inParser],
  "fnctor.get": ["read; reads field a", "-,-", { shape: PARSER, fieldName: "a", result: 9, resultType: f64 }],
  "class.new": [`opaque; ${RUNS}`, "-,-", inPoint],
  "class.super_init": [`opaque,opaque; ${RUNS}`, "-,-,none", inPoint],
  "class.super_call": [`opaque,opaque; ${RUNS}`, "-,-,-", inPoint],
  "class.get": ["read; reads field a", "-,-", { fieldName: "a" }],
  "class.set": ["write,stored; writes field a", "-,-,none", { fieldName: "a" }],
  "class.call": [`opaque,opaque; ${RUNS}`, "-,-,-", inPoint],
  "class.instanceof": ["read; reads field __tag", "-,i32", { targetShape: POINT }],
  "class.static_call": [`opaque; ${RUNS}`, "-,-", inPoint],
  "extern.new": [`opaque; ${RUNS}`, "-,-"],
  "extern.call": [`opaque,opaque; ${RUNS}`, "-,-,-"],
  "extern.prop": [`opaque; ${RUNS}`, "-,-"],
  "extern.propSet": [`opaque,opaque; ${RUNS}`, "-,-,none"],
  "extern.regex": ["throws; creates", "-"],
});

const ofPoint = { kind: "class", shape: POINT } as unknown as IrType;
const ofChild = {
  kind: "class",
  shape: { ...POINT, className: "Child", methods: [], parent: POINT },
} as unknown as IrType;
const abstractChild = {
  kind: "class",
  shape: { ...POINT, className: "Child", methods: [{ name: "m", params: [] }], parent: POINT },
} as unknown as IrType;
const storage = (bindingId: string) =>
  irSupportRef({ kind: "type", name: "s", binding: { kind: "support", bindingId } } as unknown as IrTypeRef, false);

it.each<[IrInstrKind, object, (IrType | undefined)[], string[]]>([
  ["object.new", { shape: { fields: [] } }, [f64], ["object.new values count must be 0, got 1"]],
  ["object.new", { shape: { fields: [{ type: f64 }] } }, [i32], ["object.new values 0 must be f64, got i32"]],
  ["object.new", { shape: { fields: [{ type: f64 }] } }, [string], []],
  ["closure.new", { captureFieldTypes: [f64] }, [i32], ["closure.new captures 0 must be f64, got i32"]],
  [
    "closure.new",
    { captureFieldTypes: [storage("ir-binding:v1:type:a")] },
    [undefined],
    ["closure.new captures 0 must be support-ref, got none"],
  ],
  [
    "closure.new",
    { captureFieldTypes: [f64] },
    [storage("ir-binding:v1:type:a")],
    ["closure.new captures 0 must be f64, got support-ref"],
  ],
  ["class.new", { ...inPoint, args: [] }, [], ["class.new Point args count must be 1, got 0"]],
  ["class.super_init", inPoint, [i32], ["class.super_init Point args 0 must be f64, got i32"]],
  ["class.call", inPoint, [ofPoint], []],
  ["class.call", inPoint, [ofChild], []],
  ["class.call", { ...inPoint, memberKind: "getter", target: unit("other") }, [ofPoint], []],
  [
    "class.call",
    { ...inPoint, target: unit("other") },
    [ofChild],
    ["class.call m target unit:other is not Child's unit:Point_m"],
  ],
  // The nearest member decides, also where it has no function of its own.
  ["class.call", { ...inPoint, target: unit("other") }, [abstractChild], []],
  [
    "object.new",
    { shape: { fields: [{ type: storage("ir-binding:v1:type:a") }] } },
    [storage("ir-binding:v1:type:b")],
    ["object.new values 0 must be support-ref, got another one"],
  ],
  [
    "object.new",
    { shape: { fields: [{ type: storage("ir-binding:v1:type:a") }] } },
    [storage("ir-binding:v1:type:a")],
    [],
  ],
  ["slot.write", { slotIndex: 1 }, [], ["slot.write slotIndex 1 out of bounds (function has 1 slots)"]],
  ["slot.read", { slotIndex: -1 }, [], ["slot.read slotIndex -1 out of bounds (function has 1 slots)"]],
  ["fnctor.new", { ...inParser, captureArgs: [] }, [], ["fnctor.new captureArgs count must be 1, got 0"]],
  ["fnctor.new", inParser, [f64, f64], ["fnctor.new captureArgs 0 must be string, got f64"]],
  ["fnctor.new", inParser, [string, string], ["fnctor.new args 0 must be f64, got string"]],
  ["fnctor.new", { ...inParser, constructorIdentity: null }, [], ["fnctor.new hidden identity must be present"]],
  [
    "fnctor.new",
    { ...inParser, resultType: f64 },
    [],
    ["fnctor.new resultType must be the exact nominal fnctor shape"],
  ],
  [
    "fnctor.new",
    { ...inParser, shape: WITHOUT_IDENTITY, resultType: { kind: "fnctor", shape: WITHOUT_IDENTITY } },
    [],
    ["fnctor.new hidden identity must be absent"],
  ],
  [
    "fnctor.new",
    { ...inParser, resultType: { kind: "fnctor", shape: { ...PARSER, fields: [] } } },
    [],
    ["fnctor.new resultType must be the exact nominal fnctor shape"],
  ],
  [
    "fnctor.new",
    { ...inParser, shape: OF_OBJECT, resultType: { kind: "fnctor", shape: OF_OBJECT } },
    [string, object("b")],
    ["fnctor.new args 0 must be object, got another one"],
  ],
  ["fnctor.get", { shape: PARSER, fieldName: "z" }, [parser], ["fnctor.get unknown field 'z'"]],
  [
    "fnctor.get",
    { shape: PARSER, fieldName: "a", resultType: i32 },
    [string],
    ["fnctor.get resultType does not match field 'a'", "fnctor.get receiver is not the exact nominal fnctor shape"],
  ],
  [
    "fnctor.get",
    { shape: { ...PARSER, constructorName: "" }, fieldName: "a", resultType: f64 },
    [],
    ["fnctor.get invalid shape: fnctor shape has an empty constructor name"],
  ],
])("#10141 %s with %j and operands %j", (kind, fields, operands, expected) => {
  expect(problems(sample(kind as IrInstrKind, null, fields), operands)).toEqual(expected);
});

it("#10141 the flags of captures that may have no value yet follow all captures", () => {
  const captures = [
    { name: "c", ordinal: 0, type: string, hasTdzFlag: true },
    { name: "d", ordinal: 1, type: f64, hasTdzFlag: false },
  ];
  const shape = { ...PARSER, captures, constructorIdentity: { unitId: "Parser", paramIndex: 4 } };
  const fields = { shape, captureArgs: [0, 1, 2], args: [1], result: 9, resultType: { kind: "fnctor", shape } };
  expect(problems(sample("fnctor.new", null, fields), [string, f64, i32])).toEqual([]);
  expect(problems(sample("fnctor.new", null, fields), [string, i32, f64])).toEqual([
    "fnctor.new captureArgs 1 must be f64, got i32",
    "fnctor.new captureArgs 2 must be i32, got f64",
    "fnctor.new args 0 must be f64, got i32",
  ]);
});

it("#10141 operands are evaluated in this order", () => {
  const several = INSTRUCTION_KINDS.filter((kind) => operandFields(kind).length > 1);
  expect(Object.fromEntries(several.map((kind) => [kind, operandFields(kind).join()]))).toEqual({
    binary: "lhs,rhs",
    "buffer.copy": "index,sourceIndex,count",
    "buffer.fill": "index,value,count",
    "buffer.matches": "index,value",
    "buffer.set": "index,newValue",
    "class.call": "receiver,args",
    "class.set": "value,newValue",
    "class.super_call": "receiver,args",
    "class.super_init": "args,self",
    "closure.call": "callee,args",
    "dyn.construct": "callee,args",
    "dyn.eq": "lhs,rhs",
    "dyn.instanceof": "value,target",
    "dyn.member_get": "recv,key",
    "dyn.member_set": "recv,key,value",
    "dyn.own_property": "receiver,key",
    "extern.call": "receiver,args",
    "extern.propSet": "receiver,value",
    "fnctor.new": "captureArgs,args,constructorIdentity",
    "for.loop": "inits,condValue,nexts",
    if: "cond,thenValue,elseValue",
    "memory.bulk": "address,source,length",
    "memory.store": "address,newValue",
    "object.set": "value,newValue",
    "refcell.set": "cell,value",
    select: "condition,whenTrue,whenFalse",
    "string.char_at": "value,index",
    "string.char_code_at": "value,index",
    "string.concat": "lhs,rhs",
    "string.eq": "lhs,rhs",
    "string.repeat": "value,count",
    "vec.get": "vec,index",
    "vec.set": "vec,index,newValue",
    "vec.set_length": "vec,length",
    "while.loop": "inits,condValue,nexts",
  });
});
