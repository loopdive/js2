// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Where threads wait for each other. CUDA lets each thread come to a barrier on its own way, also after others have
 * ended. WebGPU wants all threads of a group at the same barrier at the same time. Where a kernel does not promise
 * that by its form, its threads run in rounds: each goes on to the next place where it waits, all meet at one barrier,
 * and those whose wait is over go on from there.
 */
import { waysFrom } from "../llvm/lower-function.js";
import type { Block, Instruction, LlvmType, Operand, Statement, Value } from "../llvm/syntax.js";

export const BARRIER = "llvm.nvvm.barrier0";
/** Gives each thread the value of another one of its 32 neighbours. */
const EXCHANGES = ["__gpu_shuffle_xor", "__gpu_shuffle_down"];
/** An exchange in rounds: show the own value, and in the next round take the other's. */
export const OFFER = "__gpu_offer";
export const TAKE = "__gpu_take";
/** Ends a round. It is told what the thread waits for, and says whose wait is over. */
export const WAIT = "__gpu_wait";

/** What a thread waits for. */
const NOTHING = 0;
const GROUP = 1;
const NEIGHBOURS = 2;
/** The answer of `WAIT`: all have ended, or nobody waits for neighbours any more, so that the barrier opens. */
const ALL_ENDED = 0;
const BARRIER_OPENS = 1;

type Call = Extract<Instruction, { kind: "call" }>;
const calleeOf = ({ instruction }: Statement): string | undefined =>
  instruction.kind === "call" && instruction.callee.kind === "global" ? instruction.callee.name : undefined;
const waits = (statement: Statement): boolean => {
  const callee = calleeOf(statement);
  return callee === BARRIER || EXCHANGES.includes(callee ?? "");
};

const WORD = { kind: "integer", bits: 32 } as const;
const TRUTH = { kind: "integer", bits: 1 } as const;
const word = (value: number): Value => ({ type: WORD, operand: { kind: "integer", value: BigInt(value) } });
const local = (name: string, type: LlvmType = WORD): Value => ({ type, operand: { kind: "local", name } });
const callOf = (name: string, returns: LlvmType, args: readonly Value[]): Call => ({
  kind: "call",
  callee: { kind: "global", name } satisfies Operand,
  returns,
  arguments: args,
});

/** Answers which blocks control can come to from others, without passing through some. */
function reachIn(blocks: readonly Block[]) {
  const byName = new Map(blocks.map((block) => [block.name, block]));
  return (from: readonly string[], without: ReadonlySet<string> = new Set()): Set<string> => {
    const seen = new Set<string>();
    const open = [...from];
    for (let name = open.pop(); name !== undefined; name = open.pop())
      if (!without.has(name) && !seen.has(name)) {
        seen.add(name);
        open.push(...waysFrom(byName.get(name)!));
      }
    return seen;
  };
}

/** Whether every thread comes to each wait exactly once. */
function waitInStep(blocks: readonly Block[]): boolean {
  const reached = reachIn(blocks);
  const ends = blocks.filter((block) => waysFrom(block).length === 0).map(({ name }) => name);
  return blocks
    .filter(({ statements }) => statements.some(waits))
    .every((block) => {
      const around = reached([blocks[0]!.name], new Set([block.name]));
      return !reached(waysFrom(block)).has(block.name) && !ends.some((end) => around.has(end));
    });
}

/**
 * The blocks where a loop begins that some passes wait in and others do not. A thread that goes on after its wait
 * comes into the middle of such a loop, which would give it two entrances. The code would then be one switch over all
 * blocks, in which WGSL does not see that all threads come to the end of the round.
 */
function mixedLoops(blocks: readonly Block[]): Set<string> {
  const reached = reachIn(blocks);
  const waiting = new Set(blocks.filter(({ statements }) => statements.some(waits)).map(({ name }) => name));
  const entry = blocks[0]!.name;
  const found = blocks.filter((block) => {
    const { name } = block;
    if (waiting.has(name)) return false;
    const ways = waysFrom(block);
    const inLoop = reached(ways);
    if (!inLoop.has(name) || !reached(ways, waiting).has(name)) return false;
    // It is the entrance: without it, control comes to nothing else in its loop.
    const around = reached([entry], new Set([name]));
    const loop = [...inLoop].filter((other) => reached([other]).has(name));
    return loop.some((other) => waiting.has(other)) && !loop.some((other) => around.has(other));
  });
  return new Set(found.map(({ name }) => name));
}

export function inPhases(blocks: readonly Block[]): readonly Block[] {
  if (!blocks.some(({ statements }) => statements.some(waits)) || waitInStep(blocks)) return blocks;
  return new Rounds().split(blocks);
}

/** The end of a block with other names for where it goes. */
function along(end: Instruction, way: (to: string) => string): Instruction {
  if (end.kind === "jump") return { ...end, to: way(end.to) };
  if (end.kind === "branch") return { ...end, then: way(end.then), else: way(end.else) };
  if (end.kind !== "switch") return end;
  return { ...end, otherwise: way(end.otherwise), cases: end.cases.map((row) => ({ ...row, to: way(row.to) })) };
}

const START = "round.start";
const TOP = "round";
const CHOOSE = "round.choose";
/** Goes on at a place, at the beginning of a round or, for a loop with waits, within one. */
const GO = "round.go";
const BOTTOM = "round.end";
const END = "round.done";

/** The values of the frame: where a thread goes on, what it waits for, and whether the barrier opens. */
const [PLACE, WAITS_FOR, OPENS] = ["round.place", "round.waits", "round.opens"] as const;
const [NEXT_PLACE, NEXT_WAIT, ANSWER] = ["round.next", "round.nextWait", "round.answer"] as const;

const wordOf = (rows: readonly (readonly [Value, string])[]): Instruction => ({
  kind: "phi",
  type: WORD,
  incoming: rows.map(([value, from]) => ({ value, from })),
});
const equals = (name: string, value: number): Instruction => ({
  kind: "compare",
  predicate: "eq",
  left: local(name),
  right: word(value),
});

/** A thread arrives at the end of a round with the place where it goes on, and what it waits for until then. */
interface Arrival {
  readonly from: string;
  readonly place: number;
  readonly waitsFor: number;
}

class Rounds {
  private readonly arrivals: Arrival[] = [];
  /** The block that begins at each place. */
  private readonly places: string[] = [];
  /** The last part of each block that was split, which the ways out of it start from. */
  private readonly tails = new Map<string, string>();
  /** The ways to the loops that are entered over `GO`, each as a block of its own. */
  private readonly detours: { readonly name: string; readonly from: string; readonly to: string }[] = [];

  split(blocks: readonly Block[]): Block[] {
    const loops = mixedLoops(blocks);
    this.places.push(blocks[0]!.name, ...loops);
    const parts = blocks
      .flatMap((block) => this.splitBlock(block))
      .map((block) => this.withDetours(this.withTails(block), loops));
    const carried: Statement[] = [];
    const own = parts.map((block) => {
      if (!loops.has(block.name)) return block;
      const isPhi = ({ instruction }: Statement) => instruction.kind === "phi";
      carried.push(...block.statements.filter(isPhi).map((phi) => this.carriedOverGo(phi, block.name)));
      return { ...block, statements: block.statements.filter((statement) => !isPhi(statement)) };
    });
    const detours = this.detours.map(({ name }) => this.block(name, [{ kind: "jump", to: GO }]));
    return [this.block(START, [{ kind: "jump", to: TOP }]), ...this.frame(carried), ...own, ...detours];
  }

  private withDetours(block: Block, loops: ReadonlySet<string>): Block {
    const way = (to: string): string => {
      if (!loops.has(to)) return to;
      const name = `${block.name}.to.${to}`;
      if (!this.detours.some((detour) => detour.name === name)) this.detours.push({ name, from: block.name, to });
      return name;
    };
    const last = block.statements.at(-1)!;
    return {
      ...block,
      statements: [...block.statements.slice(0, -1), { ...last, instruction: along(last.instruction, way) }],
    };
  }

  /** A value that a loop begins with. Whoever goes elsewhere over `GO` leaves it as it is. */
  private carriedOverGo(phi: Statement, loop: string): Statement {
    const { type, incoming } = phi.instruction as Extract<Instruction, { kind: "phi" }>;
    const none: Value = { type, operand: { kind: "undefined" } };
    const arms = this.detours.map(({ name, from, to }) => ({
      from: name,
      value: to === loop ? incoming.find((arm) => arm.from === from)!.value : none,
    }));
    return { ...phi, instruction: { kind: "phi", type, incoming: [{ from: CHOOSE, value: none }, ...arms] } };
  }

  private block(name: string, instructions: readonly (Instruction | [result: string, Instruction])[]): Block {
    const statements = instructions.map((row): Statement => {
      const [result, instruction] = Array.isArray(row) ? row : [undefined, row];
      return { result, instruction, line: 0 };
    });
    return { name, statements };
  }

  private stop(from: string, place: number, waitsFor: number): Statement {
    this.arrivals.push({ from, place, waitsFor });
    return { result: undefined, instruction: { kind: "jump", to: BOTTOM }, line: 0 };
  }

  private splitBlock({ name, statements }: Block): Block[] {
    const parts: { name: string; statements: Statement[] }[] = [{ name, statements: [] }];
    for (const statement of statements) {
      const part = parts.at(-1)!;
      if (statement.instruction.kind === "return") part.statements.push(this.stop(part.name, 0, NOTHING));
      else if (waits(statement)) {
        const next = { name: `${name}.after${parts.length}`, statements: [] as Statement[] };
        const place = this.places.push(next.name) - 1;
        const isBarrier = calleeOf(statement) === BARRIER;
        if (!isBarrier) {
          const [offered, ...from] = (statement.instruction as Call).arguments;
          part.statements.push({
            ...statement,
            result: undefined,
            instruction: callOf(OFFER, { kind: "void" }, [offered!]),
          });
          const take = `${TAKE}${calleeOf(statement)!.slice("__gpu_shuffle".length)}`;
          next.statements.push({ ...statement, instruction: callOf(take, offered!.type, from) });
        }
        part.statements.push(this.stop(part.name, place, isBarrier ? GROUP : NEIGHBOURS));
        parts.push(next);
      } else part.statements.push(statement);
    }
    this.tails.set(name, parts.at(-1)!.name);
    return parts;
  }

  private withTails({ name, statements }: Block): Block {
    const renamed = statements.map((statement): Statement => {
      const { instruction } = statement;
      if (instruction.kind !== "phi") return statement;
      const incoming = instruction.incoming.map((arm) => ({ ...arm, from: this.tails.get(arm.from) ?? arm.from }));
      return { ...statement, instruction: { ...instruction, incoming } };
    });
    return { name, statements: renamed };
  }

  /** The loop around the rounds. A thread that has ended comes along until all have. */
  private frame(carried: readonly Statement[]): Block[] {
    const end = this.block(END, [{ kind: "return", value: undefined }]);
    return [this.top(), this.chooseRunning(), this.go(carried), this.bottom(), end];
  }

  /** Whose wait is over goes on, the others wait again. */
  private top(): Block {
    const [isNeighbour, isOpen, goesOn] = ["round.neighbour", "round.open", "round.goes"];
    const since = (first: number, next: string): Instruction =>
      wordOf([
        [word(first), START],
        [local(next), BOTTOM],
      ]);
    return this.block(TOP, [
      [PLACE, since(0, NEXT_PLACE)],
      [WAITS_FOR, since(NEIGHBOURS, NEXT_WAIT)],
      [OPENS, since(BARRIER_OPENS, ANSWER)],
      [isNeighbour, equals(WAITS_FOR, NEIGHBOURS)],
      [isOpen, equals(OPENS, BARRIER_OPENS)],
      [goesOn, { kind: "binary", operator: "or", left: local(isNeighbour, TRUTH), right: local(isOpen, TRUTH) }],
      { kind: "branch", condition: local(goesOn, TRUTH), then: CHOOSE, else: BOTTOM },
    ]);
  }

  private chooseRunning(): Block {
    const hasEnded = "round.over";
    return this.block(CHOOSE, [
      [hasEnded, equals(WAITS_FOR, NOTHING)],
      { kind: "branch", condition: local(hasEnded, TRUTH), then: BOTTOM, else: GO },
    ]);
  }

  private go(carried: readonly Statement[]): Block {
    const target = "round.target";
    const targets = this.detours.map(({ name, to }) => [word(this.places.indexOf(to)), name] as const);
    const cases = this.places.map((to, index) => ({ value: BigInt(index), to }));
    const block = this.block(GO, [
      [target, wordOf([[local(PLACE), CHOOSE], ...targets])],
      { kind: "switch", value: local(target), otherwise: this.places[0]!, cases: cases.slice(1) },
    ]);
    return { ...block, statements: [...carried, ...block.statements] };
  }

  private bottom(): Block {
    const allEnded = "round.ended";
    const arriving = (kept: string, given: (arrival: Arrival) => number): Instruction =>
      wordOf([
        ...[TOP, CHOOSE].map((from) => [local(kept), from] as const),
        ...this.arrivals.map((arrival) => [word(given(arrival)), arrival.from] as const),
      ]);
    return this.block(BOTTOM, [
      [NEXT_PLACE, arriving(PLACE, ({ place }) => place)],
      [NEXT_WAIT, arriving(WAITS_FOR, ({ waitsFor }) => waitsFor)],
      [ANSWER, callOf(WAIT, WORD, [local(NEXT_WAIT)])],
      [allEnded, equals(ANSWER, ALL_ENDED)],
      { kind: "branch", condition: local(allEnded, TRUTH), then: END, else: TOP },
    ]);
  }
}
