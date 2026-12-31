// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { PackedCode, type PackedFunction, withOwnLists } from "../src/wasm/physical/packed-code.js";

const empty = { kind: "empty" } as const;
const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: empty, body });
const fn = (list: number): PackedFunction => ({ name: "f", list, typeIdx: 0, exported: false, locals: [] });

it("visits a nested body once and resumes at its siblings and parent in order", () => {
  const code = new PackedCode(false, "neutral", 1);
  const shared: NeutralInstr[] = [{ op: "nop" }];
  const root = code.pack([
    { op: "local.get", index: 0 },
    { op: "if", blockType: empty, then: [block(shared)], else: [block(shared), { op: "drop" }] },
    { op: "return" },
  ]);
  const seen: string[] = [];
  code.walk(root, (row) => seen.push(code.name(row)));
  expect(seen).toEqual(["local.get", "if", "block", "nop", "block", "drop", "return"]);
  seen.length = 0;
  expect(
    code.some(root, (row) => {
      seen.push(code.name(row));
      return code.is(row, "nop");
    }),
  ).toBe(true);
  expect(seen).toEqual(["local.get", "if", "block", "nop"]);
});

it("remembers negative and positive answers independently, also for lists added by the pass", () => {
  const code = new PackedCode(false, "neutral", 1);
  const first: NeutralInstr[] = [{ op: "nop" }];
  const root = code.pack([block(first), block(first)]);
  const seen: string[] = [];
  const traps = code.holding((row) => {
    seen.push(code.name(row));
    return code.is(row, "unreachable");
  });
  expect(traps(root)).toBe(false);
  const next = code.pack([block(first), block([{ op: "unreachable" }]), { op: "return" }]);
  expect(traps(next)).toBe(true);
  expect(traps(next)).toBe(true);
  expect(traps(root)).toBe(false);
  expect(seen).toEqual(["block", "nop", "block", "block", "block", "unreachable"]);
});

it("releases earlier children of a copied function and keeps sharing inside each copy", () => {
  const code = new PackedCode(false, "neutral", 1);
  const first: NeutralInstr[] = [{ op: "nop" }];
  const other: NeutralInstr[] = [{ op: "return" }];
  const left = fn(code.pack(first));
  const middle = fn(code.pack([block(other), block(other), block([block(first)])]));
  const right = fn(code.pack(other));
  const result = withOwnLists(code, [left, middle, right, left]);
  expect(result[0]).toBe(left);
  expect(result[1]).not.toBe(middle);
  expect(result[2]).toBe(right);
  expect(result[3]).not.toBe(left);
  const row = code.start(result[1]!.list);
  const child = code.nestedIn(row)[0]!;
  expect(code.nestedIn(row + 1)[0]).toBe(child);
  expect(child).not.toBe(right.list);
  code.rewrite(child, [{ op: "drop" }]);
  expect(code.name(code.start(right.list))).toBe("return");
});

it("leaves finished roots alone but isolates a new body that reaches a finished list", () => {
  const base = new PackedCode(false, "neutral", 1, true);
  const original: NeutralInstr[] = [{ op: "nop" }];
  const kept = fn(base.pack(original));
  const code = base.continued(false);
  const added = fn(code.pack([block(original)]));
  const [old, next] = withOwnLists(code, [kept, added]);
  expect(old).toBe(kept);
  expect(next).not.toBe(added);
  expect(code.nestedIn(code.start(next!.list))[0]).not.toBe(kept.list);
});
