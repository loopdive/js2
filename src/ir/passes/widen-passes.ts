// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Runs neighbouring passes of a loop side by side, in the lanes of Wasm vectors, with the loops that it has
 * inside:
 *
 *     for (; j < n - 7; j += 8) { let s = (0, 0) × 4; for (k …) s += (a[i, k], a[i, k]) * b[k, j .. j+7]; c[i, j .. j+7] = s; }
 *     for (; j < n - 1; j += 2) …
 *     for (; j < n; j++) …                                        // the old loop, for the rest
 *
 * Every pass computes what it did before, in the same order, so a sum inside keeps its result to the last bit. The
 * function is one whose arrays a check has found apart (`entry-check.ts`): only what one array is asked is open here.
 */
import { type IndependentPasses, independentPassesIn } from "../analysis/independent-passes.js";
import type { ProductSum } from "../analysis/product-sums.js";
import type { Region } from "../analysis/touched-regions.js";
import { irValueTypes } from "../analysis/value-types.js";
import {
  asValueId,
  collectUses,
  flatMapArray,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrUnop,
  type IrValueId,
  mapArray,
  mapNestedBuffers,
} from "../core/nodes.js";
import { hasNestedBuffers } from "../core/node-questions.js";
import { asVal, irVal, type IrType } from "../core/types.js";
import { renameDirectOperands } from "./inline-small.js";
import { I32 } from "./new-values.js";

const V128 = irVal({ kind: "v128" });
const LANES = 2;
/** So many vectors keep two adders busy whose answer takes four cycles, and are a cache line. */
const VECTORS = 4;

const WIDE_BINARY: ReadonlyMap<string, IrBinop> = new Map<string, IrBinop>([
  ["f64.add", "f64x2.add"],
  ["f64.sub", "f64x2.sub"],
  ["f64.mul", "f64x2.mul"],
  ["f64.div", "f64x2.div"],
]);
const WIDE_UNARY: ReadonlyMap<string, IrUnop> = new Map<string, IrUnop>([
  ["f64.neg", "f64x2.neg"],
  ["f64.abs", "f64x2.abs"],
  ["f64.sqrt", "f64x2.sqrt"],
]);

const WIDE_FUNCTIONS: ReadonlyMap<string, IrUnop> = new Map<string, IrUnop>([
  ["math.sqrt", "f64x2.sqrt"],
  ["math.abs", "f64x2.abs"],
]);

type LoopQuestion = (loop: IrInstrForLoop) => IndependentPasses | undefined;

/** `fn` runs only where the check of its loop holds. */
export function widenPasses(fn: IrFunction): IrFunction {
  const question = independentPassesIn(fn, () => false);
  if (!question) return fn;
  const types = irValueTypes(fn);
  let { valueCount } = fn;
  const fresh = (): IrValueId => asValueId(valueCount++);
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const wide = instr.kind === "for.loop" ? wideValuesOf(instr, question, types) : undefined;
      return wide ? groups(instr as IrInstrForLoop, wide, fresh) : mapNestedBuffers(instr, rewrite);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount, blocks };
}

/** The numbers that differ between the passes of `loop`, if all that it does with them has a form in lanes. */
function wideValuesOf(
  loop: IrInstrForLoop,
  question: LoopQuestion,
  types: ReadonlyMap<IrValueId, IrType>,
): ReadonlySet<IrValueId> | undefined {
  const passes = question(loop);
  const compare = loop.cond.find(({ result }) => result === loop.condValue);
  const isCounted = compare?.kind === "binary" && (compare.op === "i32.lt_s" || compare.op === "i32.le_s");
  if (!passes || !isCounted || passes.counter.step !== 1 || !passes.regions.every(isNeighbourly(passes)))
    return undefined;
  const moving = new Set(passes.regions.filter(({ slope }) => slope.size > 0).flatMap(({ accesses }) => accesses));
  const search = new WideValues(passes.counter.value, moving, types);
  while (search.grows(loop.body));
  return search.fits(loop.body) ? search.numbers : undefined;
}

/**
 * Whether the passes read and store neighbouring elements, or read the same ones, and store each element only once. An
 * array that is stored to has one region: what another one touches in it, the check has not compared.
 */
const isNeighbourly =
  ({ regions, inner }: IndependentPasses) =>
  (region: Region): boolean => {
    const { slope, array, isWritten, touched } = region;
    if (array.kind !== "vec" || asVal(array.elementType)?.kind !== "f64") return false;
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
      const isNumber = asVal(this.types.get(instr.result)!)?.kind === "f64";
      (isNumber ? this.numbers : this.indexes).add(instr.result);
    }
  }

  private varies(instr: IrInstr): boolean {
    return collectUses(instr).some((value) => this.numbers.has(value) || this.indexes.has(value));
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
          return WIDE_BINARY.has(instr.op) && !this.takesIndex(instr);
        case "unary":
          return WIDE_UNARY.has(instr.op) && !this.takesIndex(instr);
        case "intrinsic":
          return WIDE_FUNCTIONS.has(instr.id) && !this.takesIndex(instr);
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

/** The loops over full groups, each of which goes on where the one before it ended, and the old one. */
function groups(loop: IrInstrForLoop, wide: ReadonlySet<IrValueId>, fresh: () => IrValueId): IrInstr[] {
  const out: IrInstr[] = [];
  let first = loop.inits![0]!;
  for (const vectors of [VECTORS, 1]) {
    const group = new PassGroup(loop, wide, vectors, fresh).loopFrom(first);
    out.push(group);
    first = group.params![0]!.result!;
  }
  return [...out, { ...loop, inits: [first] }];
}

/** `vectors · LANES` passes of `loop`, as one. */
class PassGroup {
  /** What is the same in all of them, and the indexes of the first one. */
  private readonly values = new Map<IrValueId, IrValueId>();
  /** The vectors of the others. */
  private readonly lanes = new Map<IrValueId, readonly IrValueId[]>();

  constructor(
    private readonly loop: IrInstrForLoop,
    private readonly wide: ReadonlySet<IrValueId>,
    private readonly vectors: number,
    private readonly fresh: () => IrValueId,
  ) {}

  loopFrom(first: IrValueId): IrInstrForLoop {
    const { loop } = this;
    const [param] = loop.params!;
    const params = [{ ...param!, result: this.renamed(param!.result!) }];
    const cond = loop.cond.flatMap((instr) =>
      instr.result === loop.condValue ? this.fullGroup(instr) : this.one(instr),
    );
    const body = this.all(loop.body);
    const update: IrInstr[] = [];
    const next = this.offset(params[0]!.result, this.vectors * LANES, loop, update);
    return {
      ...loop,
      loopLabel: undefined,
      params,
      inits: [first],
      cond,
      condValue: this.values.get(loop.condValue)!,
      body,
      update,
      nexts: [next],
    };
  }

  /** The condition of the last pass in the group. The end is not negative, so nothing is less than all integers. */
  private fullGroup(instr: IrInstr): IrInstr[] {
    const out: IrInstr[] = [];
    if (instr.kind !== "binary") throw new Error("widen passes: the condition of a counted loop compares");
    const rhs = this.offset(this.nameOf(instr.rhs), 1 - this.vectors * LANES, instr, out);
    return [...out, { ...instr, lhs: this.nameOf(instr.lhs), rhs, result: this.renamed(instr.result!) }];
  }

  private readonly all = (buffer: readonly IrInstr[]): IrInstr[] =>
    buffer.flatMap((instr) => {
      if (instr.kind === "for.loop") return this.inner(instr);
      const isWide = instr.kind === "vec.set" || (instr.result !== null && this.wide.has(instr.result));
      return isWide ? this.inLanes(instr) : this.one(instr);
    });

  private one(instr: IrInstr): IrInstr[] {
    const next = renameDirectOperands(instr, this.values);
    return [instr.result === null ? next : { ...next, result: this.renamed(instr.result) }];
  }

  private inner(loop: IrInstrForLoop): IrInstr[] {
    const out: IrInstr[] = [];
    const spread = (value: IrValueId, index: number, code: IrInstr[]): readonly IrValueId[] =>
      this.wide.has(loop.params![index]!.result!) ? this.lanesOf(value, loop, code) : [this.nameOf(value)];
    const inits = loop.inits!.flatMap((value, index) => spread(value, index, out));
    const params = loop.params!.flatMap((param) => {
      const value = param.result!;
      if (!this.wide.has(value)) return [{ ...param, result: this.renamed(value) }];
      const results = this.newLanes(value);
      return results.map((result) => ({ ...param, result, resultType: V128 }));
    });
    const cond = loop.cond.flatMap((instr) => this.one(instr));
    const body = this.all(loop.body);
    const update = loop.update.flatMap((instr) => this.one(instr));
    const nexts = loop.nexts!.flatMap((value, index) => spread(value, index, update));
    const condValue = this.nameOf(loop.condValue);
    return [...out, { ...loop, loopLabel: undefined, params, inits, cond, condValue, body, update, nexts }];
  }

  private inLanes(instr: IrInstr): IrInstr[] {
    const out: IrInstr[] = [];
    const { site } = instr;
    if (instr.kind === "vec.set") {
      const values = this.lanesOf(instr.newValue, instr, out);
      const index = this.nameOf(instr.index);
      values.forEach((newValue, at) =>
        out.push({
          ...instr,
          vec: this.nameOf(instr.vec),
          index: this.offset(index, at * LANES, instr, out),
          newValue,
        }),
      );
      return out;
    }
    const compute = this.computation(instr, out);
    this.newLanes(instr.result!).forEach((result, at) =>
      out.push({ ...compute(at), result, resultType: V128, site } as IrInstr),
    );
    return out;
  }

  /** What computes the vector `at`; `out` gets what comes before all of them. */
  private computation(instr: IrInstr, out: IrInstr[]): (at: number) => IrInstr {
    switch (instr.kind) {
      case "vec.get": {
        const [vec, first] = [this.nameOf(instr.vec), this.nameOf(instr.index)];
        const indexes = Array.from({ length: this.vectors }, (_, at) => this.offset(first, at * LANES, instr, out));
        return (at) => ({ ...instr, vec, index: indexes[at]! });
      }
      case "binary": {
        const [lhs, rhs] = [this.lanesOf(instr.lhs, instr, out), this.lanesOf(instr.rhs, instr, out)];
        return (at) => ({ ...instr, op: WIDE_BINARY.get(instr.op)!, lhs: lhs[at]!, rhs: rhs[at]! });
      }
      case "unary": {
        const rand = this.lanesOf(instr.rand, instr, out);
        return (at) => ({ ...instr, op: WIDE_UNARY.get(instr.op)!, rand: rand[at]! });
      }
      case "intrinsic": {
        const op = WIDE_FUNCTIONS.get(instr.id)!;
        const rand = this.lanesOf(instr.args[0]!, instr, out);
        return (at) => ({ kind: "unary", op, rand: rand[at]!, result: null, resultType: null });
      }
      default:
        throw new Error(`widen passes: ${instr.kind} has no form in lanes`);
    }
  }

  /** One vector for each pair of passes; the same one where they do not differ. */
  private lanesOf(value: IrValueId, { site }: IrInstr, out: IrInstr[]): readonly IrValueId[] {
    const known = this.lanes.get(value);
    if (known) return known;
    const result = this.fresh();
    out.push({ kind: "unary", op: "f64x2.splat", rand: this.nameOf(value), result, resultType: V128, site });
    return Array.from({ length: this.vectors }, () => result);
  }

  private newLanes(value: IrValueId): readonly IrValueId[] {
    const lanes = Array.from({ length: this.vectors }, this.fresh);
    this.lanes.set(value, lanes);
    return lanes;
  }

  private nameOf(value: IrValueId): IrValueId {
    return this.values.get(value) ?? value;
  }

  private renamed(value: IrValueId): IrValueId {
    const name = this.fresh();
    this.values.set(value, name);
    return name;
  }

  private offset(index: IrValueId, by: number, { site }: IrInstr, out: IrInstr[]): IrValueId {
    if (by === 0) return index;
    const [rhs, result] = [this.fresh(), this.fresh()];
    out.push(
      { kind: "const", value: { kind: "i32", value: by }, result: rhs, resultType: I32, site },
      { kind: "binary", op: "i32.add", lhs: index, rhs, result, resultType: I32, site },
    );
    return result;
  }
}
