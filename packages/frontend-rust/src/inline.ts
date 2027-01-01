// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Small functions in the place of their calls. rustc does this too, but on generic code, where it does not know which
 * function a call of a trait means; here every one is known.
 */
import {
  type Block,
  type BlockIndex,
  type Body,
  type Call,
  type LocalIndex,
  type Operand,
  type Place,
  placeBehind,
  type RustProgram,
  type Statement,
  type Step,
} from "./mir.js";
import { withoutOwnPointers } from "./references.js";
import { type Rewrite, rewrittenBlock } from "./rewrite.js";

/** So many statements and blocks a function has at most that is copied. */
const LARGEST_COPIED = 40;
/** So many a function has at most that takes copies. */
const LARGEST_WITH_COPIES = 1200;

type KnownCall = Extract<Call, { call: number }>;

export class Inliner {
  private readonly done = new Map<number, Body | undefined>();

  constructor(private readonly program: RustProgram) {}

  /** The body of a function with the small functions that it calls. Undefined while it is made, or if it has none. */
  bodyOf(index: number): Body | undefined {
    if (this.done.has(index)) return this.done.get(index);
    this.done.set(index, undefined);
    const { body } = this.program.functions[index]!;
    const whole = body && withoutOwnPointers(this.expanded(body), this.program.types);
    this.done.set(index, whole);
    return whole;
  }

  private expanded(body: Body): Body {
    const locals = [...body.locals];
    const blocks = [...body.blocks];
    let size = sizeOf(body);
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      // What stands before a panic runs once at most.
      if (!block || block.end === "unreachable") continue;
      for (const [at, statement] of block.code.entries()) {
        if (!("call" in statement)) continue;
        const callee = this.bodyOf(statement.call);
        const cost = callee ? sizeOf(callee) : Infinity;
        if (cost > LARGEST_COPIED || size + cost > LARGEST_WITH_COPIES) continue;
        size += cost;
        // The rest of the block gets its turn as a block of its own.
        const rest = blocks.push({ code: block.code.slice(at + 1), end: block.end }) - 1;
        const { before, copies } = copyOf(callee!, statement, locals, blocks.length, rest);
        blocks[index] = { code: [...block.code.slice(0, at), ...before], end: { goto: blocks.length } };
        blocks.push(...copies);
        break;
      }
    }
    return size === sizeOf(body) ? body : { ...body, locals, blocks };
  }
}

const sizeOf = ({ blocks }: Body): number =>
  blocks.reduce((sum, block) => sum + (block ? block.code.length + (block.end === "return" ? 0 : 1) : 0), 0);

/** `locals` gets those of the callee, whose blocks begin at `first` and end by going on to `rest`. */
function copyOf(
  callee: Body,
  call: KnownCall,
  locals: number[],
  first: BlockIndex,
  rest: BlockIndex,
): { before: Statement[]; copies: (Block | null)[] } {
  const base = locals.length;
  locals.push(...callee.locals);
  const before: Statement[] = [];
  const own = (local: LocalIndex): LocalIndex => base + local;
  const give = (to: Place, value: Operand): void => void before.push({ to, value: { use: value } });
  const given = [...call.arguments];
  const callerLocation = callee.callerLocation === undefined ? undefined : given.pop();
  for (let local = 1; local <= callee.parameters; local++) {
    const type = callee.locals[local]!;
    const whole: Place = { local: own(local), path: [], type };
    if (local !== callee.spread?.local) give(whole, given.shift()!);
    else for (const [offset, field] of callee.spread.fields) give(placeBehind(whole, offset, field), given.shift()!);
  }
  const renamed = (step: Step): Step =>
    typeof step === "object" && "index" in step ? { ...step, index: own(step.index) } : step;
  const by: Rewrite = {
    place: ({ local, path, type }) => ({ local: own(local), path: path.map(renamed), type }),
    operand: (operand) => (operand === "callerLocation" ? callerLocation : undefined),
  };
  const result: Operand = { copy: { local: own(0), path: [], type: callee.locals[0]! }, moved: true };
  const after: Statement[] = call.to ? [{ to: call.to, value: { use: result } }] : [];
  const copies = callee.blocks.map((block): Block | null => {
    if (!block) return null;
    const { code, end } = rewrittenBlock(block, by);
    if (end === "return") return { code: [...code, ...after], end: { goto: rest } };
    if (typeof end === "string") return { code, end };
    if ("goto" in end) return { code, end: { goto: first + end.goto } };
    const cases = end.cases.map(([value, target]) => [value, first + target] as const);
    return { code, end: { ...end, cases, otherwise: first + end.otherwise } };
  });
  return { before, copies };
}
