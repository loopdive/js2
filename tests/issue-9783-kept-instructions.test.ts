// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { projectionRewriter } from "../src/backend/wasmgc/program/closed-projection.js";
import { rewriteReceiverBody } from "../src/backend/wasmgc/program/receiver-arguments.js";
import { retypeCode, TYPED_BLOCKS } from "../src/backend/wasmgc/program/retype-module.js";
import { keptList, replaceChildren, rewriteChildren, withBody } from "../src/wasm/model/instruction-walk.js";
import type { ValType } from "../src/wasm/model/instructions.js";
import { seek } from "../src/wasm/physical/code-columns.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";

const block = (body: NeutralInstr[], type?: ValType): NeutralInstr => ({
  op: "block",
  blockType: type ? { kind: "val", type } : { kind: "empty" },
  body,
});
const copy = (ops: NeutralInstr[]) => [...ops];
const f64: ValType = { kind: "f64" };
const i32: ValType = { kind: "i32" };

describe("#9783 a pass keeps the code it does not change", () => {
  it("keeps a buffer, a function and an instruction whose contents stay", () => {
    const inner: NeutralInstr[] = [{ op: "nop" }];
    const op = block(inner);
    const fn = { name: "f", body: [op] };
    expect(keptList(inner, copy(inner))).toBe(inner);
    expect(withBody(fn, [op])).toBe(fn);
    expect(rewriteChildren(op, copy)).toBe(op);
  });

  it("makes new ones where the contents change, and leaves the old ones alone", () => {
    const op = block([{ op: "nop" }]);
    const fn = { name: "f", body: [op] };
    const changed = rewriteChildren(op, () => [{ op: "return" }]);
    expect(changed).toEqual(block([{ op: "return" }]));
    expect(withBody(fn, [changed])).toEqual({ name: "f", body: [changed] });
    expect(keptList(fn.body, [])).toEqual([]);
    expect(fn).toEqual({ name: "f", body: [block([{ op: "nop" }])] });
  });

  it("keeps both arms of an `if` only together", () => {
    const op: NeutralInstr = {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "nop" }],
      else: [{ op: "return" }],
    };
    const changed = rewriteChildren(op, (ops) => (ops === op.else ? [] : copy(ops)));
    expect(changed).toEqual({ ...op, else: [] });
    expect((changed as typeof op).then).toBe(op.then);
  });

  it("gives a shared buffer one version for each place with `replaceChildren`", () => {
    const op = block([{ op: "nop" }]);
    const version = replaceChildren(op, copy);
    expect(version).toEqual(op);
    expect(version).not.toBe(op);
  });

  it("keeps shared buffers shared, whether they change or stay", () => {
    const stays: NeutralInstr[] = [{ op: "nop" }];
    const changes: NeutralInstr[] = [{ op: "drop" }];
    const root = [block(stays), block(changes), block(stays), block(changes)];
    const rewrite = projectionRewriter(seek(["drop"]), (ops, child) =>
      ops.map((op) => (op.op === "drop" ? { op: "return" } : rewriteChildren(op, child))),
    );
    const bodies = rewrite(root).map((op) => (op as { body: NeutralInstr[] }).body);
    expect(bodies[0]).toBe(stays);
    expect(bodies[2]).toBe(stays);
    expect(bodies[1]).toEqual([{ op: "return" }]);
    expect(bodies[3]).toBe(bodies[1]);
  });

  it("keeps shared buffers shared in a pass that fills them after their parents", () => {
    const shared: NeutralInstr[] = [{ op: "nop" }];
    const bodies = rewriteReceiverBody([block(shared), block(shared)], () => false).map(
      (op) => (op as { body: NeutralInstr[] }).body,
    );
    expect(bodies[0]).toEqual(shared);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("keeps a function without a type that a retyping pass maps", () => {
    const fn = (type: ValType) => ({
      name: "f",
      typeIdx: 0,
      exported: false,
      locals: [{ name: "x", type }],
      body: [block([{ op: "unreachable" }], type)],
    });
    const functions = [fn(i32), fn(f64)];
    const retyped = retypeCode(
      { functions, globals: [], elements: [] },
      (type) => (type.kind === "f64" ? { kind: "f32" } : type),
      seek(TYPED_BLOCKS),
      (op, out) => out.push(op),
    ).functions;
    expect(retyped[0]).toBe(functions[0]);
    expect(retyped[1]).toEqual({ ...fn({ kind: "f32" }) });
    expect(functions[1]).toEqual(fn(f64));
  });
});
