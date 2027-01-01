// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10817) Which parameters of a function are only called, asked what they are, or handed on to another such parameter. */
import { answerForFunction, forEachBodyInstruction, forEachInLoops, isPlainCarrier } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { ofCallee } from "./known-callers.js";
import { throughCarriers, valueCall } from "./value-calls.js";

export interface CalledParameter {
  /** What the function knows the parameter by. */
  readonly names: ReadonlySet<IrValueId>;
  /** The calls of other functions that it is an argument of. */
  readonly handedOn: readonly IrInstrCall[];
  /** Whether a loop calls it, here or where it is handed on to. */
  readonly inLoop: boolean;
}

/** Whether `instr` calls one of the values `names`. */
export function callsOneOf(names: { has(value: IrValueId): boolean }, instr: IrInstr): boolean {
  const call = valueCall(instr);
  return call !== undefined && names.has(call.callee);
}

export class CalledParameters {
  readonly #known = new Map<IrFunction, readonly (CalledParameter | undefined)[]>();

  constructor(
    private readonly units: ReadonlyMap<IrUnitId, IrFunction>,
    private readonly canHaveVersions: (fn: IrFunction) => boolean,
  ) {}

  /** By the positions of the parameters. */
  of(fn: IrFunction): readonly (CalledParameter | undefined)[] {
    let known = this.#known.get(fn);
    if (!known) {
      // What a function hands on to itself stays as it is.
      this.#known.set(fn, []);
      // A closure's own function gets its captures from its first parameter.
      const isEligible =
        !fn.closureSubtype && fn.params.some(({ type }) => isPlainCarrier(type)) && this.canHaveVersions(fn);
      known = isEligible ? fn.params.map(({ value }) => this.#calledAs(value, fn)) : [];
      this.#known.set(fn, known);
    }
    return known;
  }

  #calledAs(value: IrValueId, fn: IrFunction): CalledParameter | undefined {
    const names = throughCarriers(fn, new Map([[value, value]]));
    const isNamed = (used: IrValueId) => names.has(used);
    if (fn.blocks.some((block) => collectTerminatorUses(block).some(isNamed))) return undefined;
    const handedOn: IrInstrCall[] = [];
    let escapes = false;
    forEachBodyInstruction(fn, (instr) => {
      if (escapes || (instr.result !== null && isNamed(instr.result))) return;
      const uses = directUses(instr).filter(isNamed).length;
      if (uses === 0 || (uses === 1 && (callsOneOf(names, instr) || answerForFunction(instr) !== undefined))) return;
      if (instr.kind === "call" && this.#takes(instr, isNamed)) handedOn.push(instr);
      else escapes = true;
    });
    if (escapes) return undefined;
    let inLoop = handedOn.some((call) => this.#parametersFor(call, isNamed).some((parameter) => parameter!.inLoop));
    forEachInLoops(fn, (instr) => (inLoop ||= callsOneOf(names, instr)));
    return { names: new Set(names.keys()), handedOn, inLoop };
  }

  #takes(call: IrInstrCall, isNamed: (value: IrValueId) => boolean): boolean {
    const parameters = this.#parametersFor(call, isNamed);
    return parameters.length > 0 && parameters.every((parameter) => parameter !== undefined);
  }

  #parametersFor(call: IrInstrCall, isNamed: (value: IrValueId) => boolean) {
    const callee = ofCallee(this.units, call);
    return callee ? call.args.flatMap((value, position) => (isNamed(value) ? [this.of(callee)[position]] : [])) : [];
  }
}
