// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) One IR function as indented text lines, each with the source line it comes from. Values are numbered in the
// order of their definition, so an edit that only shifts the builder's counter changes no line.

import { bufferFields, isBufferList, operandFields, type BufferValue } from "../core/instruction-fields.js";
import type {
  IrBlock,
  IrBranch,
  IrFunction,
  IrInstr,
  IrSiteId,
  IrSlotDef,
  IrTerminator,
  IrType,
  IrValueId,
} from "../core/nodes.js";
import { formatField, formatIrType, formatName, isSubjectField } from "./format-values.js";

export interface IrTextLine {
  readonly depth: number;
  readonly text: string;
  /** 1-based. Absent for a line without a source position of its own, such as a closing brace. */
  readonly sourceLine?: number;
}

/**
 * Fields that are not data of the text: the ones it shows in a place of their own, and the identities and versions
 * that change with unrelated edits.
 */
const HIDDEN_FIELDS: ReadonlySet<string> = new Set(["kind", "result", "resultType", "site", "alloc", "version"]);

/** Operands that a nested buffer usually defines: named after the buffers, where their values are known. */
const REGION_RESULTS: ReadonlySet<string> = new Set(["condValue", "nexts", "thenValue", "elseValue"]);

/** A nested buffer with the name it is shown under: a switch has one per clause, a catch clause names its slot. */
interface Region {
  readonly label: string;
  readonly body: readonly IrInstr[];
}

type LineOf = (site: IrSiteId) => number | undefined;

class FunctionText {
  readonly lines: IrTextLine[] = [];
  private readonly names = new Map<IrValueId, string>();
  private readonly slots: readonly IrSlotDef[];
  /** Inside the regions of an instruction with a result: they are one expression, which stays on its line. */
  private inExpression = false;

  constructor(
    private readonly fn: IrFunction,
    private readonly lineOf: LineOf,
  ) {
    this.slots = fn.slots ?? [];
  }

  write(): void {
    const { fn } = this;
    const params = fn.params.map((param) => `${this.define(param.value, param.type)} ${param.name}`);
    const results = fn.resultTypes.length ? ` -> ${fn.resultTypes.map(formatIrType).join(", ")}` : "";
    const modifiers = [
      fn.exported && "export",
      fn.funcKind !== "regular" && fn.funcKind,
      fn.properTail && "tail-calling",
      "func",
    ];
    const text = `${modifiers.filter(Boolean).join(" ")} @${formatName(fn.name)}(${params.join(", ")})${results} {`;
    this.line(0, text);
    for (const { index, type } of this.slots)
      this.line(1, `slot ${this.data("slotIndex", index)}: ${formatIrType({ kind: "val", val: type })}`);
    if (fn.asyncPlan) this.line(1, `async plan: ${fn.asyncPlan.states.length} states`);
    for (const block of fn.blocks) this.block(block, fn.blocks.length > 1);
    this.line(0, "}");
  }

  private line(depth: number, text: string, site?: IrSiteId): void {
    this.lines.push({ depth, text, sourceLine: site && !this.inExpression ? this.lineOf(site) : undefined });
  }

  private define(value: IrValueId, type: IrType): string {
    const name = `%${this.names.size}`;
    this.names.set(value, name);
    return `${name}: ${formatIrType(type)}`;
  }

  /** `%?` marks a value without a visible definition, which the verifier refuses. */
  private readonly use = (value: IrValueId): string => this.names.get(value) ?? `%?${value}`;

  private operand(operand: IrValueId | null | readonly IrValueId[]): string {
    if (operand === null) return "null";
    return typeof operand === "number" ? this.use(operand) : `(${operand.map(this.use).join(", ")})`;
  }

  /** A slot is shown by the name of its variable, with its index where the function has another of that name. */
  private data(name: string, value: unknown): string {
    const slot = typeof value === "number" && /[sS]lot(Index)?$/.test(name) ? this.slots[value] : undefined;
    if (!slot) return formatField(name, value);
    const unique = this.slots.filter((other) => other.name === slot.name).length === 1;
    const text = `$${formatName(slot.name)}${unique ? "" : `.${slot.index}`}`;
    return name === "slotIndex" ? text : `${name}=${text}`;
  }

  private block(block: IrBlock, labelled: boolean): void {
    const depth = labelled ? 2 : 1;
    const args = block.blockArgs.map((value, index) => this.define(value, block.blockArgTypes[index]!));
    if (labelled)
      this.line(
        1,
        `b${block.id}${args.length ? `(${args.join(", ")})` : ""}:`,
        (block.instrs[0] ?? block.terminator).site,
      );
    for (const instr of block.instrs) this.instruction(depth, instr);
    this.line(depth, this.terminator(block.terminator), block.terminator.site);
  }

  private terminator(terminator: IrTerminator): string {
    const branch = ({ target, args }: IrBranch): string => `b${target}(${args.map(this.use).join(", ")})`;
    switch (terminator.kind) {
      case "return":
        return ["return", ...terminator.values.map(this.use)].join(" ");
      case "br":
        return `br ${branch(terminator.branch)}`;
      case "br_if":
        return `br_if ${this.use(terminator.condition)} ${branch(terminator.ifTrue)} ${branch(terminator.ifFalse)}`;
      case "unreachable":
        return "unreachable";
    }
  }

  private regions(name: string, buffer: BufferValue | undefined): readonly Region[] {
    if (buffer === undefined) return [];
    if (isBufferList(name, buffer)) return buffer.map((body, index) => ({ label: `${name}[${index}]`, body }));
    if (!("body" in buffer)) return [{ label: name, body: buffer }];
    const { body, ...data } = buffer;
    return [{ label: [name, ...Object.entries(data).map(([key, value]) => this.data(key, value))].join(" "), body }];
  }

  private instruction(depth: number, instr: IrInstr): void {
    const fields = instr as unknown as Readonly<Record<string, never>>;
    const operands = operandFields(instr.kind).filter((name) => fields[name] !== undefined);
    const buffers = bufferFields(instr.kind);
    const regions = buffers.flatMap((name) => this.regions(name, fields[name]));
    const data = Object.keys(fields)
      .filter(
        (name) =>
          fields[name] !== undefined && !HIDDEN_FIELDS.has(name) && !operands.includes(name) && !buffers.includes(name),
      )
      .sort();
    const dataText = (names: readonly string[]): string[] => names.map((name) => this.data(name, fields[name]));
    const late = operands.filter((name) => REGION_RESULTS.has(name));
    const early = operands.filter((name) => !REGION_RESULTS.has(name)).map((name) => this.operand(fields[name]!));
    const head = [
      instr.kind,
      ...dataText(data.filter(isSubjectField)),
      early.join(", "),
      ...dataText(data.filter((name) => !isSubjectField(name))),
    ];
    const definition = instr.result === null ? "" : `${this.define(instr.result, instr.resultType!)} = `;
    this.line(depth, definition + head.filter(Boolean).join(" "), instr.site);
    const outer = this.inExpression;
    this.inExpression ||= instr.result !== null;
    regions.forEach(({ label, body }, index) => {
      this.line(depth, `${index === 0 ? "" : "} "}${label} {`, body[0]?.site);
      for (const inner of body) this.instruction(depth + 1, inner);
    });
    this.inExpression = outer;
    if (regions.length > 0)
      this.line(depth, ["}", ...late.map((name) => `${name}=${this.operand(fields[name]!)}`)].join(" "));
  }
}

/** The first line declares the function. */
export function irFunctionLines(fn: IrFunction, lineOf: LineOf): readonly IrTextLine[] {
  const text = new FunctionText(fn, lineOf);
  text.write();
  return text.lines;
}
