// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8530) An object literal that never leaves its function is not created: its fields become values and slots.
 *
 * A literal qualifies if every use of it is one of {@link recordUse}: a read or a write of a field the literal defines,
 * or a question about its kind. Any other use keeps the object, whatever it is, so the list below is the whole proof:
 * a use that can hand the object on, change its shape, compare it or run code with it is not in the list. A read of a
 * field the literal defines finds an own data property, so no prototype and no getter is asked.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import {
  collectTerminatorUses,
  collectUses,
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

/** Questions about the kind of a value that an ordinary object answers with no. */
const KIND_QUESTIONS: ReadonlySet<string> = new Set([
  "js.value.is_string",
  "js.value.is_number",
  "js.value.is_boolean",
  "js.value.is_function",
  "js.extern.is_undefined",
]);

interface RecordLiteral {
  /** The object and its plain copies. */
  readonly holders: Set<IrValueId>;
  readonly creation: IrInstr;
  /** Each definition of the literal, with the key it defines. */
  readonly definitions: ReadonlyMap<IrInstr, string>;
}

type RecordUse = { readonly kind: "copy" | "question" } | { readonly kind: "read" | "write"; readonly key: string };

class FunctionFacts {
  readonly definitionOf = new Map<IrValueId, IrInstr>();
  readonly usersOf = new Map<IrValueId, IrInstr[]>();
  readonly leaving = new Set<IrValueId>();

  constructor(fn: IrFunction) {
    for (const block of fn.blocks) {
      for (const root of block.instrs)
        forEachInstrDeep(root, (instr) => {
          if (instr.result !== null) this.definitionOf.set(instr.result, instr);
          for (const value of new Set(directUses(instr))) {
            const users = this.usersOf.get(value);
            if (users) users.push(instr);
            else this.usersOf.set(value, [instr]);
          }
        });
      for (const value of collectTerminatorUses(block)) this.leaving.add(value);
    }
  }

  stringOf(value: IrValueId): string | undefined {
    let definition = this.definitionOf.get(value);
    while (definition?.kind === "coerce.to_externref") definition = this.definitionOf.get(definition.value);
    return definition?.kind === "string.const" ? definition.value : undefined;
  }

  isFullDataWord(value: IrValueId): boolean {
    const definition = this.definitionOf.get(value);
    return (
      definition?.kind === "const" && definition.value.kind === "f64" && definition.value.value === FULL_DATA_DESCRIPTOR
    );
  }
}

function realmFeature(instr: IrInstr): string | undefined {
  return instr.kind === "call" && instr.target.binding.kind === "intrinsic" ? instr.target.binding.symbol : undefined;
}

/** The literal created at `start`: the definitions that follow before anything else sees the object. */
function readLiteral(buffer: readonly IrInstr[], start: number, facts: FunctionFacts): RecordLiteral {
  const creation = buffer[start]!;
  const holders = new Set([creation.result!]);
  const definitions = new Map<IrInstr, string>();
  for (const instr of buffer.slice(start + 1)) {
    if (!collectUses(instr, { deep: true }).some((value) => holders.has(value))) continue;
    if (instr.kind === "coerce.to_externref" && instr.result !== null) {
      holders.add(instr.result);
      continue;
    }
    if (realmFeature(instr) !== "js.object.define-data") break;
    const [target, key, value, word] = (instr as IrInstrCall).args as [IrValueId, IrValueId, IrValueId, IrValueId];
    const name = facts.stringOf(key);
    if (name === undefined || !holders.has(target) || holders.has(value) || !facts.isFullDataWord(word)) break;
    definitions.set(instr, name);
  }
  return { holders, creation, definitions };
}

function recordUse(instr: IrInstr, holders: ReadonlySet<IrValueId>, facts: FunctionFacts): RecordUse | undefined {
  if (instr.kind === "coerce.to_externref") return { kind: "copy" };
  if (instr.kind === "unary" && instr.op === "ref.is_null") return { kind: "question" };
  if (instr.kind === "intrinsic") return KIND_QUESTIONS.has(instr.id) ? { kind: "question" } : undefined;
  const feature = realmFeature(instr);
  if (feature !== "js.object.get" && feature !== "js.object.set") return undefined;
  const [target, name, ...rest] = (instr as IrInstrCall).args as [IrValueId, IrValueId, ...IrValueId[]];
  const receiver = rest.pop()!;
  const key = facts.stringOf(name);
  if (key === undefined || !holders.has(target) || !holders.has(receiver) || rest.some((value) => holders.has(value)))
    return undefined;
  return { kind: feature === "js.object.get" ? "read" : "write", key };
}

/** Every use of the literal outside its own definitions, or `undefined` if one of them needs the object. */
function replaceableUses(literal: RecordLiteral, facts: FunctionFacts): Map<IrInstr, RecordUse> | undefined {
  const uses = new Map<IrInstr, RecordUse>();
  const keys = new Set(literal.definitions.values());
  // The set grows while it is walked: a copy is a holder, too.
  for (const holder of literal.holders) {
    if (facts.leaving.has(holder)) return undefined;
    for (const user of facts.usersOf.get(holder) ?? []) {
      if (literal.definitions.has(user)) continue;
      const use = recordUse(user, literal.holders, facts);
      if (!use || ("key" in use && !keys.has(use.key))) return undefined;
      if (use.kind === "copy") literal.holders.add(user.result!);
      uses.set(user, use);
    }
  }
  return uses;
}

/** The rewrite of one round: what stands in place of an instruction, and which value stands for another. */
class RecordRewrite {
  readonly replacement = new Map<IrInstr, readonly IrInstr[]>();
  readonly renamed = new Map<IrValueId, IrValueId>();
  readonly slots: IrSlotDef[];

  constructor(slots: readonly IrSlotDef[]) {
    this.slots = [...slots];
  }

  replace(literal: RecordLiteral, uses: ReadonlyMap<IrInstr, RecordUse>): void {
    const written = new Set([...uses.values()].flatMap((use) => (use.kind === "write" ? [use.key] : [])));
    const slotOf = new Map([...written].map((key) => [key, this.newSlot(key)]));
    const fieldValue = new Map<string, IrValueId>();
    this.replacement.set(literal.creation, []);
    for (const [definition, key] of literal.definitions) {
      const value = (definition as IrInstrCall).args[2]!;
      fieldValue.set(key, value);
      const slotIndex = slotOf.get(key);
      this.replacement.set(definition, slotIndex === undefined ? [] : [slotWrite(slotIndex, value)]);
    }
    for (const [instr, use] of uses) {
      if (use.kind === "copy") this.replacement.set(instr, []);
      else if (use.kind === "question") this.replacement.set(instr, [bitConst(instr, 0)]);
      else this.replaceAccess(instr as IrInstrCall, use, slotOf.get(use.key), fieldValue);
    }
  }

  private replaceAccess(
    instr: IrInstrCall,
    use: { readonly kind: "read" | "write"; readonly key: string },
    slotIndex: number | undefined,
    fieldValue: ReadonlyMap<string, IrValueId>,
  ): void {
    if (slotIndex === undefined) {
      this.replacement.set(instr, []);
      this.renamed.set(instr.result!, fieldValue.get(use.key)!);
    } else if (use.kind === "read") {
      const { result, resultType } = instr;
      this.replacement.set(instr, [{ kind: "slot.read", slotIndex, result, resultType }]);
    } else {
      // [[Set]] of a writable own data property succeeds.
      const succeeded = instr.result === null ? [] : [bitConst(instr, 1)];
      this.replacement.set(instr, [slotWrite(slotIndex, instr.args[2]!), ...succeeded]);
    }
  }

  private newSlot(key: string): number {
    const index = this.slots.length;
    this.slots.push({ index, name: key, type: { kind: "externref" } });
    return index;
  }
}

function slotWrite(slotIndex: number, value: IrValueId): IrInstr {
  return { kind: "slot.write", slotIndex, value, result: null, resultType: null };
}

function bitConst(instr: IrInstr, value: number): IrInstr {
  return { kind: "const", value: { kind: "i32", value }, result: instr.result, resultType: instr.resultType };
}

function applyRewrite(fn: IrFunction, rewrite: RecordRewrite): IrFunction {
  // A field may hold what a read of another record answered.
  const renamed = new Map<IrValueId, IrValueId>();
  for (const from of rewrite.renamed.keys()) {
    let to = from;
    for (let next = rewrite.renamed.get(to); next !== undefined; next = rewrite.renamed.get(to)) to = next;
    renamed.set(from, to);
  }
  const rebuild = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    buffer.flatMap((instr) => {
      const replacement = rewrite.replacement.get(instr) ?? [mapNestedBuffers(instr, rebuild)];
      return replacement.map((next) => renameDirectOperands(next, renamed));
    });
  return {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instrs: rebuild(block.instrs),
      terminator: renameTerminatorOperands(block.terminator, renamed),
    })),
    ...(rewrite.slots.length > 0 ? { slots: rewrite.slots } : {}),
  };
}

function creations(fn: IrFunction): { buffer: readonly IrInstr[]; index: number }[] {
  const found: { buffer: readonly IrInstr[]; index: number }[] = [];
  const visit = (buffer: readonly IrInstr[]): void =>
    buffer.forEach((instr, index) => {
      if (realmFeature(instr) === "js.object.create-default") found.push({ buffer, index });
      forEachNestedBuffer(instr, visit);
    });
  for (const block of fn.blocks) visit(block.instrs);
  return found;
}

/** Locals of a function that suspends live in its frame, so a literal stays an object there. */
function suspends(fn: IrFunction): boolean {
  return fn.asyncPlan !== undefined || (fn.funcKind !== undefined && fn.funcKind !== "regular");
}

export function scalarizeRecords(fn: IrFunction): IrFunction {
  if (suspends(fn)) return fn;
  let current = fn;
  // A literal in a field of another one is free of it once the outer one is gone.
  for (let found = creations(current); found.length > 0; found = creations(current)) {
    const facts = new FunctionFacts(current);
    const rewrite = new RecordRewrite(current.slots ?? []);
    for (const { buffer, index } of found) {
      const literal = readLiteral(buffer, index, facts);
      const uses = replaceableUses(literal, facts);
      if (uses) rewrite.replace(literal, uses);
    }
    if (rewrite.replacement.size === 0) return current;
    current = applyRewrite(current, rewrite);
  }
  return current;
}
