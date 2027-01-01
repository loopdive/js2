// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9664) `console.error("…", object)` with structs. The console lists the properties of what it prints, which a struct
 * cannot answer. So the call hands over a function that makes an ordinary object with the same fields, or tells the
 * elements of an array (`stdlib/console/structs.ts`). The console calls it for each object that it comes to, and an
 * object that nothing prints costs nothing.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { STRUCT_VIEW } from "../../shared/contracts/console-output.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type Known, join, only } from "../analysis/object-flow/known.js";
import { isPrintCall, type PrintedFields, printedFields, printedWith } from "../analysis/object-flow/printing.js";
import { isSameArrayKind, type ListKind } from "../analysis/object-flow/array-forms.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { ProvenArrays } from "../analysis/object-flow/proven-arrays.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import type { IrValueId } from "../core/nodes.js";
import { type IrClassShape, type IrClosureSignature, irDynamic } from "../core/types.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { namedKey } from "../dynamic/named-keys.js";
import { emitCopyDataProperties } from "../objects/copy-data-properties.js";
import { emitDefineDataProperty } from "../objects/define-data-property.js";
import { contentOf, inheritingFrom, isHolder, prototypeSlot } from "./element-holders.js";
import { when } from "./proven-array-forms.js";
import { provenArray } from "./proven-array-views.js";
import { elementKey, number } from "./proven-array-keys.js";
import { typedArrayShapeOf } from "./proven-typed-arrays.js";
import { ordinaryTypedArray } from "./typed-array-lists.js";
import { memoryIn } from "./sealed-array-facts.js";
import type { SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import type { SealedMemory } from "./sealed-facts.js";
import { F64, I32, type SealedShape, type SealedShapes } from "./sealed-shapes.js";
import { boxed, isInstance, numberOf } from "./sealed-values.js";

/** The structs that a call can print. */
export interface SealedPrint {
  readonly objects: ReadonlyMap<SealedConstructor, PrintedFields>;
  readonly arrays: readonly ListKind[];
  readonly typedArrays: readonly SealedMemory[];
}

/** What is known of a call that prints structs. */
export function sealedPrintAt(
  call: ts.CallExpression,
  known: KnownTypes,
  constructors: Pick<SealedConstructors, "of">,
  arrays: Pick<ProvenArrays, "kindOf">,
): SealedPrint | undefined {
  if (!isPrintCall(call, known.flow, known.flow.builtIns)) return undefined;
  const given = call.arguments.map(
    (argument): Known => known.expression(api.isSpreadElement(argument) ? argument.expression : argument),
  );
  const objects = new Map<SealedConstructor, PrintedFields>();
  const kinds: ListKind[] = [];
  const typed = new Map<string, AbstractObject[]>();
  for (const object of printedWith(join(...given))) {
    const maker = constructors.of(object);
    if (maker) objects.set(maker, printedFields(object)!);
    const kind = arrays.kindOf(only(object));
    if (kind?.form === "typed") typed.set(kind.elements, [...(typed.get(kind.elements) ?? []), object]);
    else if (kind && !kinds.some((other) => isSameArrayKind(kind, other))) kinds.push(kind);
  }
  const typedArrays = [...typed.values()].map((alike) => ({
    ...memoryIn(only(...alike), arrays)!,
    mayBeNullish: false,
  }));
  const isAny = objects.size > 0 || kinds.length > 0 || typedArrays.length > 0;
  return isAny ? { objects, arrays: kinds, typedArrays } : undefined;
}

const DYNAMIC = irDynamic();
const VIEW: IrClosureSignature = Object.freeze({ params: [DYNAMIC, DYNAMIC], returnType: DYNAMIC });

/** The `this` of the call: an object with the function. */
export function lowerStructView(
  { objects, arrays, typedArrays }: SealedPrint,
  host: LiftedFunctionHost & { readonly builder: IrFunctionBuilder },
  shapes: SealedShapes,
): IrValueId {
  const views = [
    ...arrays.map((kind) => arrayView(kind, shapes)),
    ...typedArrays.map((memory) => ({
      shape: typedArrayShapeOf(memory, shapes).shape,
      show: (on: IrFunctionBuilder, value: IrValueId) => ordinaryTypedArray(on, value, memory, shapes),
    })),
    ...[...objects].map(([maker, fields]) => objectView(shapes.of.get(maker)!, fields)),
  ];
  const fill = (builder: IrFunctionBuilder, [value, index]: readonly IrValueId[]): readonly IrValueId[] => {
    const from = (at: number): IrValueId => {
      const view = views[at];
      if (!view) return value!;
      const isOne = isInstance(builder, value!, view.shape);
      return builder.emitIfElseValue(
        isOne,
        () => view.show(builder, value!, index!),
        () => from(at + 1),
        DYNAMIC,
      );
    };
    return [from(0)];
  };
  const { builder } = host;
  const parameters = [["value", DYNAMIC] as const, ["index", DYNAMIC] as const];
  const lifted = liftFunction(host, "__shown_struct", parameters, [DYNAMIC], fill, VIEW);
  const closure = builder.emitCallablePack(builder.emitClosureNew(lifted, VIEW, [], []), VIEW);
  const self = builder.emitCall(irIntrinsicFuncRef("js.object.create-null"), [], DYNAMIC)!;
  define(builder, self, STRUCT_VIEW, closure);
  return self;
}

/** How the function shows the structs of one class. */
interface View {
  readonly shape: IrClassShape;
  show(builder: IrFunctionBuilder, value: IrValueId, index: IrValueId): IrValueId;
}

const define = (builder: IrFunctionBuilder, object: IrValueId, key: string, value: IrValueId): void =>
  emitDefineDataProperty(
    builder,
    builder.emitCoerceToExternref(object),
    builder.emitCoerceToExternref(builder.emitStringConst(key)),
    builder.emitCoerceToExternref(value),
    FULL_DATA_DESCRIPTOR,
  );

const objectView = (shape: SealedShape, { always, late, hasHolder }: PrintedFields): View => ({
  shape: shape.shape,
  show(builder, value) {
    const above = prototypeSlot(builder, value, shape.shape);
    const holds = hasHolder ? isHolder(builder, above) : undefined;
    const prototype =
      holds === undefined
        ? above
        : builder.emitIfElseValue(
            holds,
            () => parentOf(builder, above),
            () => above,
            DYNAMIC,
          );
    const object = inheritingFrom(builder, prototype);
    for (const key of always) define(builder, object, key, contentOf(builder, value, key, shape));
    const inherited = late === undefined ? undefined : builder.emitDynMemberGet(object, namedKey(builder, late));
    if (holds !== undefined)
      when(builder, holds, () => emitCopyDataProperties(builder, builder.emitCoerceToExternref(object), above));
    if (late !== undefined) {
      const content = contentOf(builder, value, late, shape);
      const isOwn = builder.emitDynEq(content, inherited!, { loose: false, negate: true });
      when(builder, isOwn, () => define(builder, object, late, content));
    }
    return object;
  },
});

const parentOf = (builder: IrFunctionBuilder, object: IrValueId): IrValueId =>
  builder.emitCall(irIntrinsicFuncRef("js.object.get-prototype-of"), [object], DYNAMIC)!;

/**
 * Reads any array of the kind, whatever its elements are. Without an index it tells how many elements the vector has, as
 * -1 less that number where undefined is an element and no hole. Index -1 asks for the array with everything else.
 */
const arrayView = (kind: ListKind, shapes: SealedShapes): View => ({
  shape: shapes.arrayOf(kind).shape,
  show(builder, value, index) {
    const element = { kind: "dynamic", nullable: "both" } as const;
    const array = provenArray(builder, value, { ...kind, element, leastLength: 0, mayBeNullish: false }, shapes);
    const count = (): IrValueId => {
      const length = array.vectorLength();
      return kind.form === "growing" ? length : builder.emitBinary("f64.sub", number(builder, -1), length, F64);
    };
    const present = (): IrValueId => {
      const isRest = builder.emitBinary("f64.lt", numberOf(builder, index, false), number(builder, 0), I32);
      const own = () => boxed(builder, array.elements.from(array.read(elementKey(builder, index))));
      return builder.emitIfElseValue(isRest, () => array.others(), own, DYNAMIC);
    };
    return builder.emitIfElseValue(emitNullishTest(builder, index), () => boxed(builder, count()), present, DYNAMIC);
  },
});
