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
import { calledIntrinsic, suspendsFunction } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  mapNestedBuffers,
  type AllocSiteId,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { KIND_QUESTIONS } from "../core/intrinsics.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

interface RecordLiteral {
  /** The object and its plain copies, with the instruction that makes each. */
  readonly holders: ReadonlyMap<IrValueId, IrInstr>;
  /** Each definition of the literal, with the key it defines. */
  readonly definitions: ReadonlyMap<IrInstr, string>;
  /** Everything else that is done with a holder. */
  readonly uses: readonly IrInstr[];
}

type RecordAccess = { readonly kind: "read" | "write"; readonly key: string };
type RecordUse = RecordAccess | { readonly kind: "question" };

class FunctionFacts {
  readonly definitionOf = new Map<IrValueId, IrInstr>();
  readonly usersOf = new Map<IrValueId, IrInstr[]>();
  readonly leaving = new Set<IrValueId>();
  visits = 0;
  readonly creations: IrInstr[] = [];
  /** Where an instruction stands: its buffer, and its number in program order. */
  readonly placeOf = new Map<IrInstr, { readonly buffer: readonly IrInstr[]; readonly order: number }>();

  constructor(
    fn: IrFunction,
    private readonly callbacks?: ReadonlySet<AllocSiteId>,
  ) {
    for (const block of fn.blocks) {
      this.read(block.instrs);
      for (const value of collectTerminatorUses(block)) this.leaving.add(value);
    }
  }

  private read(buffer: readonly IrInstr[]): void {
    for (const instr of buffer) {
      this.placeOf.set(instr, { buffer, order: this.visits++ });
      if (instr.result !== null) this.definitionOf.set(instr.result, instr);
      if (
        (instr.kind === "closure.new" && instr.alloc !== undefined && this.callbacks?.has(instr.alloc)) ||
        calledIntrinsic(instr) === "js.object.create-default"
      )
        this.creations.push(instr);
      for (const value of new Set(directUses(instr))) {
        const users = this.usersOf.get(value);
        if (users) users.push(instr);
        else this.usersOf.set(value, [instr]);
      }
      forEachNestedBuffer(instr, (nested) => this.read(nested));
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

function literalUses(creation: IrInstr, facts: FunctionFacts) {
  const holders = new Map([[creation.result!, creation]]);
  const uses: IrInstr[] = [];
  // The map grows while it is walked: a copy is a holder, too.
  for (const holder of holders.keys())
    for (const user of facts.usersOf.get(holder) ?? []) {
      if (user.kind === "coerce.to_externref") holders.set(user.result!, user);
      else uses.push(user);
    }
  return { holders, uses };
}

/** The fields are the definitions that precede every other use of the object. */
function readLiteral(creation: IrInstr, facts: FunctionFacts): RecordLiteral {
  const { holders, uses } = literalUses(creation, facts);
  uses.sort((left, right) => facts.placeOf.get(left)!.order - facts.placeOf.get(right)!.order);
  const { buffer } = facts.placeOf.get(creation)!;
  const definitions = new Map<IrInstr, string>();
  for (const instr of uses) {
    if (facts.placeOf.get(instr)!.buffer !== buffer || calledIntrinsic(instr) !== "js.object.define-data") break;
    const [target, key, value, word] = (instr as IrInstrCall).args as [IrValueId, IrValueId, IrValueId, IrValueId];
    const name = facts.stringOf(key);
    if (name === undefined || !holders.has(target) || holders.has(value) || !facts.isFullDataWord(word)) break;
    definitions.set(instr, name);
  }
  return { holders, definitions, uses: uses.filter((instr) => !definitions.has(instr)) };
}

/** Once calls are copied, only optional-call tests and the function's own
 * initializer may remain. Let ordinary DCE retire the unused closure and casts. */
function discardInitialization(creation: IrInstr, facts: FunctionFacts, rewrite: RecordRewrite): void {
  const { holders, uses } = literalUses(creation, facts);
  for (const id of holders.keys()) if (facts.leaving.has(id)) return;
  for (const use of uses) {
    if (
      use.kind === "call" &&
      calledIntrinsic(use) === "js.object.init-function" &&
      use.result === null &&
      holders.has(use.args[0]!) &&
      !use.args.slice(1).some((value) => holders.has(value))
    )
      continue;
    if (!isKindQuestion(use)) return;
  }
  for (const use of uses) {
    const callable = use.kind === "intrinsic" && use.id === "js.value.is_function";
    rewrite.replacement.set(use, use.kind === "call" ? [] : [bitConst(use, callable ? 1 : 0)]);
  }
}

const isKindQuestion = (instr: IrInstr) =>
  (instr.kind === "unary" && instr.op === "ref.is_null") ||
  (instr.kind === "intrinsic" && KIND_QUESTIONS.has(instr.id));

function recordUse(instr: IrInstr, holders: RecordLiteral["holders"], facts: FunctionFacts): RecordUse | undefined {
  if (isKindQuestion(instr)) return { kind: "question" };
  const feature = calledIntrinsic(instr);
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
  for (const holder of literal.holders.keys()) if (facts.leaving.has(holder)) return undefined;
  const uses = new Map<IrInstr, RecordUse>();
  const keys = new Set(literal.definitions.values());
  for (const user of literal.uses) {
    const use = recordUse(user, literal.holders, facts);
    if (!use || (use.kind !== "question" && !keys.has(use.key))) return undefined;
    uses.set(user, use);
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
    for (const maker of literal.holders.values()) this.replacement.set(maker, []);
    for (const [definition, key] of literal.definitions) {
      const value = (definition as IrInstrCall).args[2]!;
      fieldValue.set(key, value);
      const slotIndex = slotOf.get(key);
      this.replacement.set(definition, slotIndex === undefined ? [] : [slotWrite(slotIndex, value)]);
    }
    for (const [instr, use] of uses) {
      if (use.kind === "question") this.replacement.set(instr, [bitConst(instr, 0)]);
      else this.replaceAccess(instr as IrInstrCall, use, slotOf.get(use.key), fieldValue);
    }
  }

  private replaceAccess(
    instr: IrInstrCall,
    use: RecordAccess,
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

/**
 * A returned or passed literal still needs an object. Leave all its computations
 * in order and put the allocation with the definitions, where the table planner
 * can see them. A plain own definition on an unobserved, extensible literal
 * cannot call a setter. Nothing can see a partially built object on a throw.
 */
function delayLiteral(creation: IrInstr, literal: RecordLiteral, facts: FunctionFacts, rewrite: RecordRewrite): void {
  const definitions = [...literal.definitions.keys()];
  const last = definitions.at(-1);
  if (!last || definitions.some((d) => d.kind !== "call" || d.result !== null || d.args[0] !== creation.result)) return;
  const end = facts.placeOf.get(last)!.order;
  if (end === facts.placeOf.get(creation)!.order + definitions.length) return;
  // Even an alias before the last definition would lose dominance. Include
  // uses in nested arms, not just instructions in the literal's buffer.
  for (const use of facts.usersOf.get(creation.result!) ?? []) {
    if (!literal.definitions.has(use) && facts.placeOf.get(use)!.order < end) return;
  }
  rewrite.replacement.set(creation, []);
  for (const definition of definitions) rewrite.replacement.set(definition, []);
  rewrite.replacement.set(last, [creation, ...definitions]);
}

export function scalarizeRecords(
  fn: IrFunction,
  groupDefinitions = false,
  callbacks?: ReadonlySet<AllocSiteId>,
): IrFunction {
  if (suspendsFunction(fn)) return fn;
  // A literal in a field of another one is free of it once the outer one is gone.
  for (let current = fn; ; ) {
    const facts = new FunctionFacts(current, callbacks);
    const rewrite = new RecordRewrite(current.slots ?? []);
    const pending: [IrInstr, RecordLiteral][] = [];
    for (const creation of facts.creations) {
      if (creation.kind === "closure.new") {
        discardInitialization(creation, facts, rewrite);
        continue;
      }
      const literal = readLiteral(creation, facts);
      const uses = replaceableUses(literal, facts);
      if (uses) rewrite.replace(literal, uses);
      else if (groupDefinitions && literal.definitions.size) pending.push([creation, literal]);
    }
    if (rewrite.replacement.size === 0) {
      // A shared instruction has no unique position. In nested buffers an
      // early break or a caught throw could skip the new allocation site.
      if (!pending.length || facts.visits !== facts.placeOf.size) return current;
      const roots = new Set(current.blocks.map((block) => block.instrs));
      for (const [creation, literal] of pending) {
        if (roots.has(facts.placeOf.get(creation)!.buffer)) delayLiteral(creation, literal, facts, rewrite);
      }
      return rewrite.replacement.size ? applyRewrite(current, rewrite) : current;
    }
    current = applyRewrite(current, rewrite);
  }
}
