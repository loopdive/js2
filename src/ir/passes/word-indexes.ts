// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) What a loop need not do behind a check of `entry-check.ts`. JavaScript computes an index with numbers and
 * tests that it is an integer below the length. The check has made sure of both, so that i32 arithmetic is enough:
 *
 *     const at = i * n + k;                                        // at = convert(i) * n + convert(k)
 *     isInteger(at) && at < a.length ? a[at] : NaN                 // a[i * trunc(n) + k]
 *
 * The number stays for whatever else uses it, and goes with the dead code where nothing does.
 */
import { MAX_CHECKED_BOUND } from "../analysis/counter-bounds.js";
import type { IndependentPasses } from "../analysis/independent-passes.js";
import type { IrDefinitions } from "../analysis/value-ranges.js";
import {
  forEachInstrDeep,
  type IrBinop,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrForLoop,
  type IrValueId,
  mapNestedBuffers,
} from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { I32, type NewValues } from "./new-values.js";
import { renameDirectOperands } from "./inline-small.js";

const WORD_ARITHMETIC: ReadonlyMap<string, IrBinop> = new Map<string, IrBinop>([
  ["f64.add", "i32.add"],
  ["f64.sub", "i32.sub"],
  ["f64.mul", "i32.mul"],
]);
const WORD_COMPARISONS: ReadonlyMap<string, IrBinop> = new Map<string, IrBinop>([
  ["f64.lt", "i32.lt_s"],
  ["f64.le", "i32.le_s"],
]);

/** `loop` as it may run behind its check, and what goes in front of it. */
export function withWordIndexes(
  loop: IrInstrForLoop,
  { counter, inner }: IndependentPasses,
  defs: IrDefinitions,
  added: NewValues,
): { before: readonly IrInstr[]; loop: IrInstrForLoop } {
  const words = new WordIndexes(loop, new Set([counter, ...inner].map(({ value }) => value)), defs, added);
  const [rewritten] = words.rewrite([loop]);
  return { before: words.before, loop: rewritten as IrInstrForLoop };
}

class WordIndexes {
  readonly before: IrInstr[] = [];
  /** What the loop computes. */
  private readonly inside = new Set<IrValueId>();
  /** The indexes that were numbers, and what is accessed at each. */
  private readonly arrays = new Map<IrValueId, Set<IrValueId>>();
  /** The numbers that are indexes. */
  private readonly numbers = new Set<IrValueId>();
  private readonly comparisons = new Set<IrValueId>();
  /** What the counters are compared with. */
  private readonly ends = new Set<IrValueId>();
  /** The integer that each number is, where only the arithmetic of indexes makes it. */
  private readonly words = new Map<IrValueId, IrValueId>();
  private readonly renamed = new Map<IrValueId, IrValueId>();

  constructor(
    private readonly loop: IrInstrForLoop,
    private readonly counters: ReadonlySet<IrValueId>,
    private readonly defs: IrDefinitions,
    private readonly added: NewValues,
  ) {
    forEachInstrDeep(loop, (instr) => {
      if (instr.result !== null) this.inside.add(instr.result);
      if (instr.kind === "for.loop") this.addEnd(instr);
      if (instr.kind !== "vec.get" && instr.kind !== "vec.set") return;
      const { vec, index } = instr;
      this.arrays.set(index, (this.arrays.get(index) ?? new Set()).add(vec));
      const def = defs.get(index);
      if (def?.kind === "unary" && def.op === "i32.trunc_sat_f64_s") this.numbers.add(def.rand);
    });
  }

  private addEnd({ condValue }: IrInstrForLoop): void {
    this.comparisons.add(condValue);
    const compare = this.defs.get(condValue);
    if (compare?.kind !== "binary" || !WORD_COMPARISONS.has(compare.op)) return;
    const converted = this.defs.get(compare.lhs);
    const counter = converted?.kind === "unary" ? converted.rand : compare.lhs;
    if (this.counters.has(counter)) this.ends.add(compare.rhs);
  }

  readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const instr of buffer) this.append(instr, out);
    return out;
  };

  private append(instr: IrInstr, out: IrInstr[]): void {
    if (instr.kind === "unary" && instr.op === "i32.trunc_sat_f64_s" && this.arrays.has(instr.result!)) {
      const word = this.wordOf(instr.rand);
      if (word !== undefined) return void this.renamed.set(instr.result!, word);
    }
    if (instr.kind === "binary" && this.isPassedTest(instr)) {
      out.push({ ...instr, kind: "const", value: { kind: "i32", value: 1 } } as IrInstr);
      return;
    }
    if (instr.kind === "for.loop") {
      out.push(this.withWordCounters(instr));
      return;
    }
    const comparison = instr.kind === "binary" ? this.comparisonOf(instr) : undefined;
    out.push(comparison ?? renameDirectOperands(mapNestedBuffers(instr, this.rewrite), this.renamed));
    this.addWord(instr, out);
  }

  /** The number that a counter was comes from the integer that it is now. */
  private withWordCounters(loop: IrInstrForLoop): IrInstr {
    const numbers = loop.params!.flatMap(({ result, resultType }, position) =>
      this.counters.has(result!) && asVal(resultType!)?.kind === "f64" ? [position] : [],
    );
    const params = [...loop.params!];
    const converted: IrInstr[] = [];
    for (const position of numbers) {
      const { result, resultType, site } = params[position]!;
      const rand = this.added.next();
      this.words.set(result!, rand);
      params[position] = { ...params[position]!, result: rand, resultType: I32 };
      converted.push({ kind: "unary", op: "f64.convert_i32_s", rand, result, resultType, site });
    }
    const inits = loop.inits!.map((value, position) => (numbers.includes(position) ? this.wordOf(value)! : value));
    const inside = mapNestedBuffers(loop, this.rewrite) as IrInstrForLoop;
    const nexts = loop.nexts!.map((value, position) => (numbers.includes(position) ? this.wordOf(value)! : value));
    const cond = [...converted, ...inside.cond];
    return renameDirectOperands({ ...inside, params, inits, nexts, cond }, this.renamed);
  }

  /** Whether a counter has reached its end, which the check knows to be an integer too. */
  private comparisonOf(instr: IrInstrBinary): IrInstr | undefined {
    const op = this.comparisons.has(instr.result!) ? WORD_COMPARISONS.get(instr.op) : undefined;
    const lhs = op && this.words.get(instr.lhs);
    const isCounter = lhs !== undefined && (this.counters.has(lhs) || this.counters.has(instr.lhs));
    const rhs = isCounter ? this.wordOf(instr.rhs) : undefined;
    return op && lhs !== undefined && rhs !== undefined ? { ...instr, op, lhs, rhs } : undefined;
  }

  /** The integer of a number that the loop has just computed. */
  private addWord(instr: IrInstr, out: IrInstr[]): void {
    if (instr.kind === "unary" && instr.op === "f64.convert_i32_s") {
      this.words.set(instr.result!, this.renamed.get(instr.rand) ?? instr.rand);
    } else if (instr.kind === "const" && instr.value.kind === "f64" && Number.isInteger(instr.value.value)) {
      if (Math.abs(instr.value.value) < 2 ** 31)
        this.words.set(instr.result!, this.added.constantWord(instr.value.value, instr, out));
    } else if (instr.kind === "binary") {
      const op = WORD_ARITHMETIC.get(instr.op);
      const lhs = op && this.wordOf(instr.lhs);
      const rhs = op && this.wordOf(instr.rhs);
      if (op && lhs !== undefined && rhs !== undefined)
        this.words.set(instr.result!, this.added.word({ kind: "binary", op, lhs, rhs }, instr, out));
    }
  }

  private wordOf(number: IrValueId): IrValueId | undefined {
    if (!this.words.has(number) && !this.inside.has(number)) {
      const def = this.defs.get(number);
      if (def?.kind === "const") this.addWord(def, this.before);
      else {
        const word = { kind: "unary", op: "i32.trunc_sat_f64_s", rand: number } as const;
        this.words.set(number, this.added.word(word, this.loop, this.before));
      }
    }
    return this.words.get(number);
  }

  /** Whether the test asks what the check has asked for all passes. */
  private isPassedTest({ op, lhs, rhs }: IrInstrBinary): boolean {
    if (op === "f64.le") return this.isLimited(lhs) && this.isLimit(rhs);
    if (op === "f64.eq") return this.isIndexTruncated(lhs, rhs) || this.isIndexTruncated(rhs, lhs);
    const length = op === "i32.lt_u" ? this.defs.get(rhs) : undefined;
    return length?.kind === "vec.len" && this.arrays.get(lhs)?.has(length.vec) === true;
  }

  /** Whether it is the magnitude of the end of a counter. */
  private isLimited(value: IrValueId): boolean {
    const def = this.defs.get(value);
    return def?.kind === "unary" && def.op === "f64.abs" && this.ends.has(def.rand);
  }

  private isLimit(value: IrValueId): boolean {
    const def = this.defs.get(value);
    return def?.kind === "const" && def.value.kind === "f64" && def.value.value >= MAX_CHECKED_BOUND;
  }

  private isIndexTruncated(value: IrValueId, number: IrValueId): boolean {
    const def = this.defs.get(value);
    return def?.kind === "unary" && def.op === "f64.trunc" && def.rand === number && this.numbers.has(number);
  }
}
