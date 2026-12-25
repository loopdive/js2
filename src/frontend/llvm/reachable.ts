// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Drops the ways that a program promises never to go, and the blocks that only they lead to. */
import { waysFrom } from "./lower-function.js";
import type { Block, Instruction } from "./syntax.js";

export function withoutImpossibleWays(blocks: readonly Block[]): Block[] {
  const byName = new Map(blocks.map((block) => [block.name, block]));
  const impossible = new Set<string>();
  for (let before = -1; before !== impossible.size; ) {
    before = impossible.size;
    for (const block of blocks) {
      const ways = waysFrom(block);
      const ends = ways.length === 0 && block.statements.at(-1)!.instruction.kind === "unreachable";
      if (ends || (ways.length > 0 && ways.every((way) => impossible.has(way)))) impossible.add(block.name);
    }
  }
  const end = (instruction: Instruction): Instruction => {
    if (instruction.kind !== "branch") return instruction;
    if (impossible.has(instruction.then)) return { kind: "jump", to: instruction.else };
    return impossible.has(instruction.else) ? { kind: "jump", to: instruction.then } : instruction;
  };
  const kept = new Map<string, Block>();
  const open = [blocks[0]!.name];
  for (let name = open.pop(); name !== undefined; name = open.pop()) {
    if (kept.has(name)) continue;
    const { statements } = byName.get(name)!;
    const last = statements.at(-1)!;
    const block = { name, statements: [...statements.slice(0, -1), { ...last, instruction: end(last.instruction) }] };
    kept.set(name, block);
    open.push(...waysFrom(block));
  }
  const goesTo = (from: string, to: string): boolean => kept.has(from) && waysFrom(kept.get(from)!).includes(to);
  return blocks.flatMap(({ name }) => {
    const block = kept.get(name);
    if (!block) return [];
    const statements = block.statements.map((statement) => {
      const { instruction } = statement;
      if (instruction.kind !== "phi") return statement;
      const incoming = instruction.incoming.filter(({ from }) => goesTo(from, name));
      return { ...statement, instruction: { ...instruction, incoming } };
    });
    return [{ name, statements }];
  });
}
