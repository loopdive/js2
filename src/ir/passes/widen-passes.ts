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
import { independentPassesIn } from "../analysis/independent-passes.js";
import { sideBySidePasses } from "../analysis/side-by-side-passes.js";
import { irValueTypes } from "../analysis/value-types.js";
import type { IrFunction, IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { F64_LANES, V128 } from "./f64-lanes.js";
import { renameDirectOperands } from "./inline-small.js";
import { groupIterations } from "./iteration-groups.js";
import { I32 } from "./new-values.js";

/** So many vectors keep two adders busy whose answer takes four cycles, and are a cache line. */
const VECTORS = 4;

/** `fn` runs only where the check of its loop holds. */
export function widenPasses(fn: IrFunction): IrFunction {
  const question = independentPassesIn(fn, () => false);
  if (!question) return fn;
  const types = irValueTypes(fn);
  return groupIterations(fn, (loop, _, fresh) => {
    const passes = question(loop);
    const wide = passes && sideBySidePasses(loop, passes, F64_LANES, types);
    return wide && groups(loop, wide, fresh);
  });
}

/** The loops over full groups, each of which goes on where the one before it ended, and the old one. */
function groups(loop: IrInstrForLoop, wide: ReadonlySet<IrValueId>, fresh: () => IrValueId): IrInstrForLoop[] {
  const out: IrInstrForLoop[] = [];
  let first = loop.inits![0]!;
  for (const vectors of [VECTORS, 1]) {
    const group = new PassGroup(loop, wide, vectors, fresh).loopFrom(first);
    out.push(group);
    first = group.params![0]!.result!;
  }
  return [...out, { ...loop, inits: [first] }];
}

/** `vectors · F64_LANES.count` passes of `loop`, as one. */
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
    const next = this.offset(params[0]!.result, this.vectors * F64_LANES.count, loop, update);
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
    const rhs = this.offset(this.nameOf(instr.rhs), 1 - this.vectors * F64_LANES.count, instr, out);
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
          index: this.offset(index, at * F64_LANES.count, instr, out),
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
        const indexes = Array.from({ length: this.vectors }, (_, at) =>
          this.offset(first, at * F64_LANES.count, instr, out),
        );
        return (at) => ({ ...instr, vec, index: indexes[at]! });
      }
      case "binary": {
        const [lhs, rhs] = [this.lanesOf(instr.lhs, instr, out), this.lanesOf(instr.rhs, instr, out)];
        return (at) => ({ ...instr, op: F64_LANES.operators.get(instr.op)!, lhs: lhs[at]!, rhs: rhs[at]! });
      }
      case "unary": {
        const rand = this.lanesOf(instr.rand, instr, out);
        return (at) => ({ ...instr, op: F64_LANES.functions.get(instr.op)!, rand: rand[at]! });
      }
      case "intrinsic": {
        const op = F64_LANES.functions.get(instr.id)!;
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
    out.push({ kind: "unary", op: F64_LANES.splat, rand: this.nameOf(value), result, resultType: V128, site });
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
