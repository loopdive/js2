// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8857: which local holds the key of a site. A wrong answer reads another property without any error, so the proof is
// checked on instructions built by hand, also in orders that the compiler does not emit today.
import { describe, expect, it } from "vitest";
import { globalLocals } from "../src/backend/wasmgc/program/global-locals.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";

const KEY = 7;
const LOCAL = 3;
const global: NeutralInstr = { op: "global.get", index: KEY };
const save: NeutralInstr = { op: "local.set", index: LOCAL };
const use: NeutralInstr = { op: "local.get", index: LOCAL };
const drop: NeutralInstr = { op: "drop" };
const one: NeutralInstr = { op: "i32.const", value: 1 };
const block = (...body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
const loop = (...body: NeutralInstr[]): NeutralInstr => ({ op: "loop", blockType: { kind: "empty" }, body });
const when = (then: NeutralInstr[], otherwise: NeutralInstr[] = []): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then,
  else: otherwise,
});

/** The global that LOCAL holds at the one `use`, found through every nested sequence. */
function constantAtUse(body: NeutralInstr[]): number | undefined {
  const locals = globalLocals({ name: "f", typeIdx: 0, locals: [], body, exported: false }, () => false);
  const find = (ops: NeutralInstr[]): [NeutralInstr[], number] | undefined => {
    const i = ops.indexOf(use);
    if (i >= 0) return [ops, i];
    for (const op of ops) {
      const nested = op.op === "if" ? [op.then, op.else ?? []] : "body" in op ? [op.body as NeutralInstr[]] : [];
      for (const child of nested) {
        const found = find(child);
        if (found) return found;
      }
    }
    return undefined;
  };
  return locals.constant(...find(body)!, LOCAL)?.index;
}

describe("#8857 the global that a local holds", () => {
  const shared = [use, drop];
  it.each<[string, NeutralInstr[], number | undefined]>([
    ["a write before the use", [global, save, use, drop], KEY],
    ["a write before the block of the use", [global, save, block(loop(use, drop))], KEY],
    ["a write in the same arm", [one, when([global, save, block(use, drop)])], KEY],
    ["a write after the use", [use, drop, global, save], undefined],
    ["a write after the use in a loop, which the first round does not see", [loop(use, drop, global, save)], undefined],
    ["a write in an arm that may not run", [one, when([global, save]), use, drop], undefined],
    ["a write in the other arm", [one, when([global, save], [use, drop])], undefined],
    [
      "a write in a block that a branch can leave",
      [block(one, { op: "br_if", depth: 0 }, global, save), use],
      undefined,
    ],
    ["a second write before the use", [global, save, { op: "global.get", index: 8 }, save, use, drop], undefined],
    ["a second write after the use", [loop(global, save, use, drop, one, save)], undefined],
    ["a tee as the second write", [global, save, one, { op: "local.tee", index: LOCAL }, drop, use], undefined],
    ["a use in a sequence that two places share", [one, when(shared), global, save, one, when(shared)], undefined],
    ["a value that is no global", [one, save, use, drop], undefined],
    ["no write, as for a parameter", [use, drop], undefined],
  ])("%s", (_, body, answer) => {
    expect(constantAtUse(body)).toBe(answer);
  });

  it("the hint survives a local that feeds itself", () => {
    const itself = globalLocals({ name: "f", typeIdx: 0, locals: [], body: [use, save], exported: false }, () => false);
    expect(itself.variable(LOCAL)).toBe(false);
    const held = globalLocals(
      { name: "f", typeIdx: 0, locals: [], body: [global, save], exported: false },
      () => false,
    );
    expect(held.variable(LOCAL)).toBe(true);
  });
});
