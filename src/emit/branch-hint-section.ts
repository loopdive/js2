// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The custom section that tells an engine which way the branches of a module usually go. It stands in front of the code. */
import { Reader } from "../wasm/code-immediates.js";
import type { WasmEncoder } from "./encoder.js";

export const BRANCH_HINT_SECTION = "metadata.code.branch_hint";

/** What the condition of the `if` or `br_if` at `offset`, counted from the declaration of the locals, usually is. */
export interface BranchHint {
  readonly offset: number;
  readonly usually: 0 | 1;
}

/** The hints of each function, by its index. Functions and hints are in the order of the code. */
export type BranchHints = ReadonlyMap<number, readonly BranchHint[]>;

export function writeBranchHintSection(hints: BranchHints, module: WasmEncoder): void {
  if (hints.size === 0) return;
  module.section(0, (section) => {
    section.name(BRANCH_HINT_SECTION);
    section.vector([...hints], ([index, branches]) => {
      section.u32(index);
      section.vector(branches as BranchHint[], ({ offset, usually }) => {
        section.u32(offset);
        section.u32(1);
        section.byte(usually);
      });
    });
  });
}

export function readBranchHints(module: WebAssembly.Module): BranchHints {
  const contents = WebAssembly.Module.customSections(module, BRANCH_HINT_SECTION);
  return new Map(contents.flatMap((content) => [...decodeBranchHints(new Uint8Array(content))]));
}

/** Reads what stands behind the name of the section. */
export function decodeBranchHints(content: Uint8Array): BranchHints {
  const hints = new Map<number, BranchHint[]>();
  const reader = new Reader(content);
  for (let functions = reader.u32(); functions > 0; functions--) {
    const branches: BranchHint[] = [];
    hints.set(reader.u32(), branches);
    for (let count = reader.u32(); count > 0; count--) {
      const offset = reader.u32();
      const [usually] = reader.blob();
      branches.push({ offset, usually: usually === 0 ? 0 : 1 });
    }
  }
  return hints;
}
