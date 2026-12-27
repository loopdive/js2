// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10010) What a loop reads from globals and from objects that are the same in all passes:
 *
 *     for (let x = 0; x < scene.w; x++) out[x] = scene.lens.k * x;
 *
 * All of it can run in front of the loop, once the objects are known to be of the classes that the loop takes them for.
 */
import { isA, isView } from "../core/node-questions.js";
import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrValueId,
} from "../core/nodes.js";
import type { IrClassId } from "../../shared/contracts/ir-identity.js";
import type { IrClassShape, IrType } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { keyOf, type LoopConstant, type LoopConstants, READS_OBJECTS } from "./loop-constants.js";
import type { IrLoop } from "./slot-ssa.js";

/** `object` is an instance of one of the classes. */
interface ExpectedInstance {
  readonly object: LoopConstant;
  readonly shapes: readonly IrClassShape[];
  /** What the loop calls the object where it needs this. */
  readonly value: IrValueId;
}

/** Whether a pass goes on without an error. */
interface ExpectedCondition {
  readonly condition: LoopConstant;
  readonly holds: boolean;
}

/** What has to be so in front of the loop. */
export type Expected = ExpectedInstance | ExpectedCondition;

export class LoopReads {
  /** What no pass does if all is as expected: the reads, and the ways into errors. */
  readonly instructions = new Set<IrInstr>();
  /** Each can rely on the ones before it. */
  readonly expected: Expected[] = [];
  readonly #constants: LoopConstants;
  readonly #defs: SlotFacts["defs"];
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  #classes: ReadonlyMap<IrClassId, IrClassShape> | undefined;

  constructor(loop: IrLoop, constants: LoopConstants, { defs }: SlotFacts, types: ReadonlyMap<IrValueId, IrType>) {
    this.#constants = constants;
    this.#defs = defs;
    this.#types = types;
    forEachNestedBuffer(loop, this.#collect);
  }

  /** What stays in the passes if nothing can make sure of what it needs is no work for a pass: the loop is not divided. */
  readonly #collect = (buffer: readonly IrInstr[]): void => {
    for (const instr of buffer) {
      const needed = this.#isConstantRead(instr) ? this.#neededBy(instr) : undefined;
      if (needed) {
        this.#takeOut([instr]);
        this.expected.push(...needed.filter((instance) => !isKnown(instance, this.expected)));
      } else if (instr.kind === "if.stmt" && this.#constants.staysTheSame(instr.cond) && mayThrow(instr)) {
        const holds = !throws(instr.then);
        this.#takeOut(holds ? instr.else : instr.then);
        this.expected.push({ condition: this.#constants.of(instr.cond)!, holds });
        this.#collect(holds ? instr.then : instr.else);
      } else forEachNestedBuffer(instr, this.#collect);
    }
  };

  #takeOut(buffer: readonly IrInstr[]): void {
    for (const instr of buffer) forEachInstrDeep(instr, (nested) => void this.instructions.add(nested));
  }

  #isConstantRead({ kind, result }: IrInstr): boolean {
    const isRead = kind === "global.get" || kind === "if" || READS_OBJECTS.has(kind);
    return isRead && this.#constants.staysTheSame(result!);
  }

  /** What has to be so that `instr` can run in front of the loop, or undefined if nothing there can make sure of it. */
  #neededBy(instr: IrInstr): readonly ExpectedInstance[] | undefined {
    if (instr.kind === "if") return this.#neededByChoice(instr);
    if (instr.kind !== "coerce.from_externref") return [];
    const shape = this.#classOf(instr.resultType!);
    return shape && [this.#instance(instr.value, shape)];
  }

  #neededByAll(buffer: readonly IrInstr[]): readonly ExpectedInstance[] | undefined {
    const all: ExpectedInstance[] = [];
    for (const instr of buffer) {
      const needed = this.#neededBy(instr);
      if (!needed) return undefined;
      all.push(...needed);
    }
    return all;
  }

  #neededByChoice(choice: IrInstrIf): readonly ExpectedInstance[] | undefined {
    const test = this.#defs.get(choice.cond);
    const tested = test?.kind === "class.instanceof" ? this.#instance(test.value, test.targetShape) : undefined;
    const then = this.#neededByAll(choice.then);
    if (tested && this.#constants.isGuard(choice)) return then && [tested, ...then];
    const otherwise = this.#neededByAll(choice.else);
    if (!then || !otherwise) return undefined;
    if (!tested) return [...then, ...otherwise];
    // An object that an arm reads itself is only there if the test has the answer for that arm.
    const own = new Set<IrValueId | null>();
    forEachInstrDeep(choice, ({ result }) => void own.add(result));
    const needed = [
      ...then.filter((instance) => !isKnown(instance, [tested])),
      ...otherwise.map((instance) => orTested(instance, tested)),
    ];
    return needed.some(({ value }) => own.has(value)) ? undefined : needed;
  }

  #instance(value: IrValueId, shape: IrClassShape): ExpectedInstance {
    const def = this.#defs.get(value);
    if (isView(def)) return this.#instance(def.value, shape);
    return { object: this.#constants.objectBehind(value), shapes: [shape], value };
  }

  /** The class whose instances a value of `type` refers to. */
  #classOf(type: IrType): IrClassShape | undefined {
    if (type.kind === "class") return type.shape;
    if (type.kind !== "val" || type.typeRef?.binding.kind !== "class") return undefined;
    this.#classes ??= new Map(
      [...this.#types.values()].flatMap((known) =>
        known.kind === "class" ? [[known.shape.classId, known.shape]] : [],
      ),
    );
    return this.#classes.get(type.typeRef.binding.classId);
  }
}

const isSame = (one: ExpectedInstance, other: ExpectedInstance): boolean => keyOf(one.object) === keyOf(other.object);

/** What `instance` has to be if it is only needed where it is not what was `tested`. */
const orTested = (instance: ExpectedInstance, tested: ExpectedInstance): ExpectedInstance =>
  isSame(instance, tested) ? { ...instance, shapes: [...instance.shapes, ...tested.shapes] } : instance;

const isKnown = (instance: ExpectedInstance, known: readonly Expected[]): boolean =>
  known.some(
    (one) =>
      "object" in one &&
      isSame(one, instance) &&
      one.shapes.every((shape) => instance.shapes.some((expected) => isA(shape, expected.classId))),
  );

const throws = (buffer: readonly IrInstr[]): boolean => buffer.at(-1)?.kind === "throw";

const mayThrow = ({ then, else: otherwise }: IrInstrIfStmt): boolean => throws(then) || throws(otherwise);
