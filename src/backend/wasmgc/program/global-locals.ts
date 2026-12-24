// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";

interface Place {
  readonly ops: NeutralInstr[];
  readonly i: number;
}

/** What the locals of a function hold of the module's globals. `isRead` names the calls that read a property. */
export function globalLocals(
  fn: WasmFunction<NeutralInstr>,
  isRead: (call: Extract<NeutralInstr, { op: "call" }>) => boolean,
) {
  const writes = new Map<number, Place[]>();
  const parents = new Map<NeutralInstr[], Place[]>();
  function scan(ops: NeutralInstr[]): void {
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee") {
        const places = writes.get(op.index);
        if (places) places.push({ ops, i });
        else writes.set(op.index, [{ ops, i }]);
      }
      walkChildren(op, (child) => {
        const known = parents.get(child);
        if (known) known.push({ ops, i });
        else {
          parents.set(child, [{ ops, i }]);
          scan(child);
        }
      });
    }
  }
  scan(fn.body);

  // Code after a write in its own sequence, or nested there, runs after the write. A shared sequence has several places.
  function follows(write: Place, { ops, i }: Place): boolean {
    if (ops === write.ops) return i > write.i;
    const places = parents.get(ops);
    return places?.length === 1 && follows(write, places[0]!);
  }

  const variables = new Map<string, boolean>();
  function isVariable(local: number, reads: number): boolean {
    const id = `${local}:${reads}`;
    let answer = variables.get(id);
    if (answer === undefined) {
      // A local that feeds itself says nothing.
      variables.set(id, false);
      answer = !!writes.get(local)?.every(({ ops, i }) => holdsVariable(ops, i - 1, reads));
      variables.set(id, answer);
    }
    return answer;
  }
  function holdsVariable(ops: NeutralInstr[], i: number, reads: number): boolean {
    const op = ops[i];
    if (op?.op === "global.get") return true;
    if (op?.op === "local.get") return isVariable(op.index, reads);
    if (op?.op === "block") return holdsVariable(op.body, op.body.length - 1, reads);
    if (op?.op === "if") return [op.then, op.else ?? []].every((arm) => holdsVariable(arm, arm.length - 1, reads));
    const base = ops[i - 3];
    return (
      reads > 0 &&
      op?.op === "call" &&
      isRead(op) &&
      (base?.op === "local.get" || base?.op === "local.tee") &&
      isVariable(base.index, 0)
    );
  }

  return {
    /** The one global whose value `local` holds at this place. */
    constant(ops: NeutralInstr[], i: number, local: number): Extract<NeutralInstr, { op: "global.get" }> | undefined {
      const [write, second] = writes.get(local) ?? [];
      if (!write || second || !follows(write, { ops, i })) return;
      const value = write.ops[write.i - 1];
      return value?.op === "global.get" ? value : undefined;
    },
    /** Only a hint: `local` holds a variable of the module, or of the scope object that such a variable names. */
    variable: (local: number) => isVariable(local, 1),
  };
}
