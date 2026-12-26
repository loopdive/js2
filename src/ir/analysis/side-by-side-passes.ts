// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Whether neighbouring passes of a loop may run in the lanes of a vector, with the loops that it has inside.
 * `independent-passes.ts` has shown that they may run in any order: open are the form of each access and each operator.
 */
import { collectUses, type IrInstr, type IrInstrForLoop, type IrValueId } from "../core/nodes.js";
import { hasNestedBuffers } from "../core/node-questions.js";
import { type IrType, irTypeEquals } from "../core/types.js";
import type { IndependentPasses } from "./independent-passes.js";
import type { ProductSum } from "./product-sums.js";
import type { Lanes } from "./side-by-side-loop.js";
import type { Region } from "./touched-regions.js";

/** What counts. */
const HEAD: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>(["const", "unary", "binary", "vec.len"]);

/** The numbers that differ between the passes of `loop`, if all that it does with them has a form in lanes. */
export function sideBySidePasses(
  loop: IrInstrForLoop,
  passes: IndependentPasses,
  lanes: Lanes,
  types: ReadonlyMap<IrValueId, IrType>,
): ReadonlySet<IrValueId> | undefined {
  const compare = loop.cond.find(({ result }) => result === loop.condValue);
  const isCounted = compare?.kind === "binary" && (compare.op === "i32.lt_s" || compare.op === "i32.le_s");
  if (!isCounted || passes.counter.step !== 1 || !passes.regions.every(isNeighbourly(passes, lanes.element)))
    return undefined;
  const moving = new Set(passes.regions.filter(({ slope }) => slope.size > 0).flatMap(({ accesses }) => accesses));
  const search = new WideValues(passes.counter.value, moving, lanes, types);
  const head = [...loop.cond, ...loop.update];
  while (search.grows([...head, ...loop.body]));
  return search.onlyCounts(head) && search.fits(loop.body) ? search.numbers : undefined;
}

/**
 * Whether the passes read and store neighbouring elements, or read the same ones, and store each element only once. An
 * array that is stored to has one region: what another one touches in it, the check has not compared.
 */
const isNeighbourly =
  ({ regions, inner }: IndependentPasses, element: IrType) =>
  (region: Region): boolean => {
    const { slope, array, isWritten, touched } = region;
    if (array.kind !== "vec" || !irTypeEquals(array.elementType, element)) return false;
    if (slope.size > 0 && !isOne(slope)) return false;
    if (!isWritten) return true;
    const counters = new Set(inner.map(({ value }) => value));
    const isFixed = [...touched[0]!.start.values()].every(({ values }) => !values.some((value) => counters.has(value)));
    const isAlone = regions.every(
      (other) => other === region || other.array.kind !== "vec" || other.array.value !== array.value,
    );
    return isFixed && touched.length === 1 && isAlone;
  };

const isOne = (sum: ProductSum): boolean =>
  sum.size === 1 && [...sum.values()].every(({ factor, values }) => factor === 1 && values.length === 0);

/** Which values differ between the passes, and how. */
class WideValues {
  readonly numbers = new Set<IrValueId>();
  /** Those that are the counter, and more or less of what is the same in all passes. */
  private readonly indexes: Set<IrValueId>;

  constructor(
    counter: IrValueId,
    /** The accesses to an element of its own in each pass. */
    private readonly moving: ReadonlySet<IrInstr>,
    private readonly lanes: Lanes,
    private readonly types: ReadonlyMap<IrValueId, IrType>,
  ) {
    this.indexes = new Set([counter]);
  }

  /** Goes over `buffer` once; a loop inside may carry a number to its next pass. */
  grows(buffer: readonly IrInstr[]): boolean {
    const before = this.numbers.size + this.indexes.size;
    for (const instr of buffer) this.look(instr);
    return this.numbers.size + this.indexes.size > before;
  }

  private look(instr: IrInstr): void {
    if (instr.kind === "for.loop") {
      instr.params?.forEach(({ result }, index) => {
        if (this.numbers.has(instr.inits![index]!) || this.numbers.has(instr.nexts![index]!)) this.numbers.add(result!);
      });
      this.grows(instr.body);
    } else if (instr.result !== null && this.varies(instr)) {
      const isNumber = irTypeEquals(this.types.get(instr.result)!, this.lanes.element);
      (isNumber ? this.numbers : this.indexes).add(instr.result);
    }
  }

  private varies(instr: IrInstr): boolean {
    return collectUses(instr).some((value) => this.numbers.has(value) || this.indexes.has(value));
  }

  /** Whether the condition and the update, which run once for a whole group, do nothing else, and nothing uses them. */
  onlyCounts(head: readonly IrInstr[]): boolean {
    return head.every(({ kind, result }) => HEAD.has(kind) && !this.numbers.has(result!));
  }

  /** Whether each instruction is the same in all passes, computes an index, or has a form in lanes. */
  fits(buffer: readonly IrInstr[]): boolean {
    return buffer.every((instr) => {
      if (instr.kind === "for.loop") return this.fitsLoop(instr);
      if (instr.kind === "vec.set") return this.isMoving(instr) && !this.indexes.has(instr.newValue);
      if (!this.varies(instr)) return instr.kind !== "br.label" && !hasNestedBuffers(instr);
      switch (instr.kind) {
        case "vec.get":
          return this.isMoving(instr);
        case "binary":
          if (this.indexes.has(instr.result!)) return !this.takesNumber(instr);
          return this.lanes.operators.has(instr.op) && !this.takesIndex(instr);
        case "unary":
          return this.lanes.functions.has(instr.op) && !this.takesIndex(instr);
        case "intrinsic":
          return this.lanes.functions.has(instr.id) && !this.takesIndex(instr);
        default:
          return false;
      }
    });
  }

  private fitsLoop(loop: IrInstrForLoop): boolean {
    const head = [...loop.cond, ...loop.update];
    const carriesIndex = [...loop.inits!, ...loop.nexts!].some((value) => this.indexes.has(value));
    return !carriesIndex && head.every((instr) => !this.varies(instr)) && this.fits(loop.body);
  }

  private isMoving(access: Extract<IrInstr, { kind: "vec.get" | "vec.set" }>): boolean {
    return this.moving.has(access) && this.indexes.has(access.index);
  }
  private takesNumber = (instr: IrInstr): boolean => collectUses(instr).some((value) => this.numbers.has(value));
  private takesIndex = (instr: IrInstr): boolean => collectUses(instr).some((value) => this.indexes.has(value));
}
