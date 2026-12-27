// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10010) What a loop reads from globals and from objects that are the same in all passes:
 *
 *     for (let x = 0; x < scene.w; x++) out[x] = scene.lens.k * x;
 *
 * All of it can run in front of the loop, once the objects are known to be of the classes that the loop takes them for.
 */
import { isA } from "../core/node-questions.js";
import { forEachInstrDeep, forEachNestedBuffer, type IrInstr, type IrValueId } from "../core/nodes.js";
import type { IrClassShape } from "../core/types.js";
import type { SlotFacts } from "./affine-index.js";
import { keyOf, type LoopConstant, type LoopConstants, READS_OBJECTS } from "./loop-constants.js";
import type { IrLoop } from "./slot-ssa.js";

/** `object` is an instance of one of the classes. */
export interface ExpectedInstance {
  readonly object: LoopConstant;
  readonly shapes: readonly IrClassShape[];
}

/** What has to hold in front of the loop. A pass would throw an error if `error` were true. */
export type Expected = ExpectedInstance | { readonly error: LoopConstant };

export class LoopReads {
  /** What no pass does if all is as expected: the reads, and what throws the errors. */
  readonly instructions = new Set<IrInstr>();
  /** Each may concern a field of the objects before it. */
  readonly expected: Expected[] = [];
  readonly #constants: LoopConstants;
  readonly #defs: SlotFacts["defs"];
  /** What is computed only if a condition holds. */
  readonly #conditional = new Set<IrValueId>();

  constructor(loop: IrLoop, constants: LoopConstants, { defs }: SlotFacts) {
    this.#constants = constants;
    this.#defs = defs;
    forEachNestedBuffer(loop, this.#collect);
  }

  readonly #collect = (buffer: readonly IrInstr[]): void => {
    for (const instr of buffer) {
      const needed = this.#neededInFront(instr);
      if (needed) {
        this.#leave([instr]);
        this.expected.push(...needed.filter((instance) => !isKnown(instance, this.expected)));
      } else if (instr.kind === "if.stmt" && this.#constants.staysTheSame(instr.cond) && throws(instr.then)) {
        this.#leave(instr.then);
        this.expected.push({ error: this.#constants.of(instr.cond)! });
        this.#collect(instr.else);
      } else forEachNestedBuffer(instr, this.#collect);
    }
  };

  #leave(buffer: readonly IrInstr[]): void {
    for (const instr of buffer) forEachInstrDeep(instr, (nested) => void this.instructions.add(nested));
  }

  /** What has to hold so that `instr` can run in front of the loop, if it is a read that can. */
  #neededInFront(instr: IrInstr): readonly ExpectedInstance[] | undefined {
    if (!this.#isConstantRead(instr)) return undefined;
    const needed = this.#neededBy(instr);
    const isAlwaysThere = ({ object }: ExpectedInstance): boolean =>
      object.value === undefined || !this.#conditional.has(object.value);
    return needed.every(isAlwaysThere) ? needed : undefined;
  }

  #isConstantRead({ kind, result }: IrInstr): boolean {
    const isRead = kind === "global.get" || kind === "if" || READS_OBJECTS.has(kind);
    return isRead && this.#constants.staysTheSame(result!);
  }

  readonly #neededBy = (instr: IrInstr): readonly ExpectedInstance[] => {
    if (instr.kind === "coerce.from_externref")
      return [this.#instance(instr.value, this.#constants.classOf(instr.resultType!)!)];
    if (instr.kind !== "if") return [];
    const test = this.#defs.get(instr.cond)!;
    const tested = test.kind === "class.instanceof" ? this.#instance(test.value, test.targetShape) : undefined;
    const known = tested ? [tested] : [];
    const needed = instr.then.flatMap(this.#neededBy).filter((instance) => !isKnown(instance, known));
    if (this.#constants.isGuard(instr)) return [...known, ...needed];
    for (const conditional of [...instr.then, ...instr.else])
      forEachInstrDeep(conditional, ({ result }) => void this.#conditional.add(result!));
    const otherwise = instr.else.flatMap(this.#neededBy);
    return [...needed, ...(tested ? otherwise.map((instance) => orTested(instance, tested)) : otherwise)];
  };

  #instance(value: IrValueId, shape: IrClassShape): ExpectedInstance {
    return { object: this.#constants.objectBehind(value), shapes: [shape] };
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
