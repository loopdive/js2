// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) Why a value has no proven type, in the words of the source.

import {
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import { type Work, workOf } from "./slow-work.js";

/** What the compiler shows of the cause of some work. */
export interface Cause {
  readonly reason: string;
  /** What has no proven type, for work that a proven type of it would avoid. */
  readonly unproven?: string;
  readonly fix?: string;
}

/** Where a value comes from. */
interface Origin {
  readonly unproven: string;
  /** The parameter that it is. */
  readonly param?: string;
}

/** Whether a variable has its name from the source, not from the compiler. */
const isSourceName = (name: string): boolean => /^(?!__)[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name);

const variable = (name: string): Origin | undefined => (isSourceName(name) ? { unproven: `\`${name}\`` } : undefined);

/** The values of a function that always are one text, such as the key of `o.x`. */
export function constantTexts({ blocks }: IrFunction): ReadonlyMap<IrValueId, string> {
  const texts = new Map<IrValueId, string>();
  const enter = (instr: IrInstr): void => {
    if (instr.result === null) return;
    const text =
      instr.kind === "string.const"
        ? instr.value
        : instr.kind === "coerce.to_externref"
          ? texts.get(instr.value)
          : undefined;
    if (text !== undefined) texts.set(instr.result, text);
  };
  for (const { instrs } of blocks) for (const root of instrs) forEachInstrDeep(root, enter);
  return texts;
}

/** Where the values of a function come from and go to, in the words of its source. */
export class ValueNames {
  private readonly definitions = new Map<IrValueId, IrInstr>();
  private readonly takers = new Map<IrValueId, Cause>();
  /** The result that a value of one arm becomes. */
  private readonly joins = new Map<IrValueId, IrValueId>();
  private readonly params: ReadonlyMap<IrValueId, string>;

  constructor(
    private readonly fn: IrFunction,
    private readonly texts: ReadonlyMap<IrValueId, string>,
    /** The function of the source that a call goes to. */
    private readonly ownName: (call: IrInstrCall) => string | undefined,
    /** A function split off another one has parameters that the source does not know. */
    hasSourceParams: boolean,
  ) {
    this.params = new Map(hasSourceParams ? fn.params.map(({ value, name }) => [value, name]) : []);
    const returned: Cause = {
      reason: "the function returns any value",
      fix:
        hasSourceParams && !fn.exported
          ? `if \`${fn.name}\` can only return a number, return one on every path`
          : undefined,
    };
    for (const { instrs, terminator } of fn.blocks) {
      for (const root of instrs) forEachInstrDeep(root, (instr) => this.enter(instr));
      if (terminator.kind === "return") for (const value of terminator.values) this.takers.set(value, returned);
    }
  }

  private enter(instr: IrInstr): void {
    if (instr.result !== null) this.definitions.set(instr.result, instr);
    if (instr.kind === "if" && instr.result !== null)
      for (const value of [instr.thenValue, instr.elseValue]) this.joins.set(value, instr.result);
    if (instr.kind === "slot.write") this.holds(instr.value, this.slot(instr.slotIndex), true);
    if (instr.kind === "global.set") this.holds(instr.value, instr.target.name, false);
    if (instr.kind === "call") for (const arg of instr.args) this.takers.set(arg, this.callee(instr));
  }

  private holds(value: IrValueId, name: string, isLocal: boolean): void {
    if (!isSourceName(name)) return;
    // The caller chooses the first value of a parameter.
    const isParam = this.fn.params.some((param) => param.name === name);
    this.takers.set(value, {
      reason: `\`${name}\` holds any value`,
      fix: isLocal && !isParam ? `if \`${name}\` can only be a number, make it one from its first value on` : undefined,
    });
  }

  private callee(call: IrInstrCall): Cause {
    const own = this.ownName(call);
    if (own !== undefined) return { reason: `\`${own}\` takes any value` };
    const work = workOf(call);
    return { reason: work ? `the code that takes it ${work.text}` : "a helper of the compiler takes any value" };
  }

  private slot(index: number): string {
    return this.fn.slots![index]!.name;
  }

  /** Why the compiler could not avoid the work of `instr`: what it works on or, for a box, what takes it. */
  cause(instr: IrInstr, { causes, fix }: Work, isInLoop: boolean): Cause | undefined {
    if (causes.length === 0) return this.taker(instr.result!);
    const operands = directUses(instr);
    const origins = causes.map((index) => this.origin(operands[index]!)).filter((origin) => origin !== undefined);
    if (origins.length === 0) return undefined;
    const params = new Set(origins.map(({ param }) => param).filter((param) => param !== undefined));
    const [{ unproven }] = origins as [Origin];
    return {
      reason: `the type of ${unproven} is not proven`,
      unproven,
      fix: params.size > 0 ? fix?.([...params], isInLoop) : undefined,
    };
  }

  private taker(value: IrValueId): Cause | undefined {
    const joined = this.joins.get(value);
    return this.takers.get(value) ?? (joined === undefined ? undefined : this.taker(joined));
  }

  /** What a call answers, in the words of the source: what was read, or whose result it is. */
  private result(call: IrInstrCall): Origin | undefined {
    const own = this.ownName(call);
    if (own !== undefined) return { unproven: `the result of \`${own}\`` };
    const work = workOf(call);
    if (!work) return undefined;
    if (work.reads === undefined) return { unproven: "an intermediate result" };
    const [object, key] = call.args as [IrValueId, IrValueId];
    const name = work.reads === "property" ? this.texts.get(key) : undefined;
    if (name !== undefined) return { unproven: `the property \`${name}\`` };
    const owner = this.origin(object)?.unproven;
    return { unproven: owner ? `an element of ${owner}` : "an element" };
  }

  private origin(value: IrValueId): Origin | undefined {
    const param = this.params.get(value);
    if (param !== undefined) return { param, unproven: `the parameter \`${param}\`` };
    const definition = this.definitions.get(value);
    switch (definition?.kind) {
      case "coerce.to_externref":
        return this.origin(definition.value);
      case "if":
        return this.origin(definition.thenValue) ?? this.origin(definition.elseValue);
      case "slot.read":
        return variable(this.slot(definition.slotIndex));
      case "loop.param":
        return variable(definition.name);
      case "global.get":
        return variable(definition.target.name);
      case "call":
        return this.result(definition);
      default:
        return undefined;
    }
  }
}
