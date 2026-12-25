// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9499) The states of a frame follow each other directly; only what is entered from outside goes through the dispatch.
import { describe, expect, it } from "vitest";
import { structuredStates, type StateControl } from "../src/runtime/wasmgc/frame/state-control.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

type Nested = NeutralInstr & {
  readonly body?: NeutralInstr[];
  readonly then?: NeutralInstr[];
  readonly depth?: number;
};

/** Runs structured code whose states are named by `data.drop` markers: `[state]` visits one, `cell` is local 0. */
function visited(code: NeutralInstr, start: number, takes: (state: number) => boolean): number[] {
  const path: number[] = [];
  let cell = start;
  const stack: number[] = [];
  /** How many labels the code leaves; -1 where it runs on, Infinity where it ends. */
  const run = (list: readonly NeutralInstr[]): number => {
    for (const instr of list as readonly Nested[]) {
      let left = -1;
      if (instr.op === "i32.const") stack.push(instr.value);
      else if (instr.op === "local.set") cell = stack.pop()!;
      else if (instr.op === "local.get") stack.push(cell);
      else if (instr.op === "data.drop") {
        path.push(instr.dataIdx);
        if (path.length > 10_000) throw new Error("does not end");
        stack.push(takes(instr.dataIdx) ? 1 : 0);
      } else if (instr.op === "br") return instr.depth;
      else if (instr.op === "br_table") return instr.targets[stack.pop()!] ?? instr.defaultDepth;
      else if (instr.op === "i32.sub") stack.push((stack.splice(-2, 1)[0]! - stack.pop()!) >>> 0);
      else if (instr.op === "return") return Number.POSITIVE_INFINITY;
      else if (instr.op === "unreachable") throw new Error("reached no state");
      else if (instr.op === "if") left = stack.pop() ? run(instr.then) - 1 : -1;
      else if (instr.op === "block") left = run(instr.body) - 1;
      else if (instr.op === "loop") {
        do left = run(instr.body) - 1;
        while (left === -1);
      } else throw new Error(instr.op);
      if (left >= 0) return left;
    }
    return -1;
  };
  run([code]);
  return path;
}

const structured = (successors: number[][], entries: number[] = [0]): NeutralInstr => {
  const emit: StateControl["emit"] = (state, jump) => {
    const [first, second] = successors[state]!;
    const visit = { op: "data.drop", dataIdx: state } as NeutralInstr;
    if (first === undefined) return [visit, { op: "return" }];
    if (second === undefined) return [visit, ...jump(first)];
    return [visit, { op: "if", blockType: { kind: "empty" }, then: jump(first, 1) }, ...jump(second)];
  };
  return structuredStates({
    successors,
    entries,
    emit,
    move: (_source, target, dispatched) =>
      dispatched
        ? [
            { op: "i32.const", value: target },
            { op: "local.set", index: 0 },
          ]
        : [],
    read: [{ op: "local.get", index: 0 }],
  });
};

/** The same walk over the graph itself. */
function walked(successors: number[][], start: number, takes: (state: number) => boolean): number[] {
  const path = [start];
  for (let state = start; successors[state]!.length > 0; path.push(state)) {
    const [first, second] = successors[state]!;
    state = second === undefined || takes(state) ? first! : second;
  }
  return path;
}

const depthOf = (code: NeutralInstr): number => {
  const { body = [], then = [] } = code as Nested;
  return 1 + Math.max(0, ...[...body, ...then].map(depthOf));
};

describe("#9499 the states of a frame as nested blocks", () => {
  it.each([
    ["a diamond", [[1, 2], [3], [3], []], [0]],
    ["sides that meet in different places", [[1, 2], [3, 4], [4], [5], [5], []], [0]],
    ["a side that ends", [[1, 2], [], [3], [4, 5], [], []], [0]],
    ["a state behind two entries", [[1], [3], [3], [4], []], [0, 2]],
    ["an entry that a state goes to as well", [[1, 2], [2], [3], []], [0, 2]],
  ] as [string, number[][], number[]][])("walks %s as the graph does", (_name, successors, entries) => {
    const code = structured(successors, entries);
    for (const start of entries)
      for (let choice = 0; choice < 1 << successors.length; choice++) {
        const takes = (state: number): boolean => ((choice >> state) & 1) === 1;
        expect(visited(code, start, takes)).toEqual(walked(successors, start, takes));
      }
  });

  it("walks a loop inside a loop, entered at the outer one's end too", () => {
    // 1 and 2 are the heads, 3 the inner body, 5 the state that a resume enters.
    const successors = [[1], [2, 6], [3, 4], [2], [], [1], []];
    const code = structured(successors, [0, 5]);
    const taker = () => {
      let turns = 0;
      return (state: number): boolean => (state === 2 ? ++turns % 3 !== 0 : true);
    };
    for (const start of [0, 5]) expect(visited(code, start, taker())).toEqual(walked(successors, start, taker()));
  });

  it.each([
    // Each step may end the function, or meets again behind two sides.
    ["steps that meet again", 5, (at: number) => [[at + 1, at + 2], [], [at + 3, at + 4], [at + 5], [at + 5]], []],
    ["states in a row", 1, (at: number) => [[at + 1]], []],
    // A resume enters each step's second state, and the end of a step is entered from both.
    ["many resumes", 3, (at: number) => [[at + 2], [at + 2], [at + 3]], [1]],
  ] as [string, number, (at: number) => number[][], number[]][])(
    "does not nest with the length of a function: %s",
    (_name, size, step, resumed) => {
      const count = Math.floor(6000 / size);
      const starts = Array.from({ length: count }, (_, index) => index * size);
      const successors = [...starts.flatMap(step), []];
      const code = structured(successors, [0, ...starts.flatMap((at) => resumed.map((entry) => at + entry))]);
      expect(depthOf(code)).toBeLessThan(200);
      const takes = (state: number): boolean => state % 5 === 2 && state % 2 === 0;
      for (const start of [0, (count - 2) * size + (resumed[0] ?? 0)])
        if (start === 0 || resumed.length)
          expect(visited(code, start, takes)).toEqual(walked(successors, start, takes));
    },
  );
});

describe("#9499 what a catch needs stands in the frame", () => {
  const source = `
    function* g(a) {
      let seen = "", kept = 0;
      outer: for (let i = 0; i < 4; i++) {
        const step = "s" + String(i);
        try {
          kept = kept + 1;
          if (i === a) throw new Error(step);
          yield step + String(kept);
          kept = kept + 10;
          try {
            if (i === a + 1) throw new Error("inner");
          } catch (error) {
            seen = seen + "i" + String(kept);
            continue outer;
          } finally {
            seen = seen + "f";
          }
        } catch (error) {
          seen = seen + "c" + step + String(kept);
        }
        seen = seen + String(i);
      }
      return seen + String(a) + String(kept);
    }
    var out = "";
    for (let a = 0; a < 5; a++) {
      const it = g(a);
      let r = it.next();
      while (!r.done) { out = out + r.value + ","; r = a === 3 ? it.throw(new Error("t")) : it.next(); }
      out = out + r.value + ";";
    }
`;
  it("answers as node does", async () => {
    await agreesWithNode(source, true, runnerOptions());
  }, 60_000);
});
