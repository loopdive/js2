// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Jumps out of nested loops and blocks. WGSL only leaves the innermost one, so a jump further out leaves one after
 * the other, and a variable says where it goes. A labeled block is a `switch` with one arm: `break` leaves it, and
 * `continue` still means the loop around it.
 */
import type { IrLabelId } from "../../core/nodes.js";

type Mode = "break" | "continue";
interface Around {
  readonly label: IrLabelId | undefined;
  readonly isLoop: boolean;
  /** The jumps that leave this one on their way further out. */
  readonly passing: Map<number, { readonly label: IrLabelId; readonly mode: Mode }>;
}

export class Jumps {
  private readonly around: Around[] = [];
  private readonly codes = new Map<string, number>();

  get usesVariable(): boolean {
    return this.codes.size > 0;
  }

  /** What `write` writes stands in a loop or block. Answers the lines that must stand behind that. */
  within(label: IrLabelId | undefined, isLoop: boolean, write: () => void): string[] {
    const passing: Around["passing"] = new Map();
    this.around.push({ label, isLoop, passing });
    write();
    this.around.pop();
    return Array.from(passing, ([code, { label: to, mode }]) => {
      const direct = this.direct(to, mode);
      if (direct) return `if (leaving == ${code}u) { leaving = 0u; ${direct} }`;
      this.around.at(-1)!.passing.set(code, { label: to, mode });
      return `if (leaving == ${code}u) { break; }`;
    });
  }

  jump(label: IrLabelId, mode: Mode): string {
    const direct = this.direct(label, mode);
    if (direct) return direct;
    const key = `${label} ${mode}`;
    const code = this.codes.get(key) ?? this.codes.size + 1;
    this.codes.set(key, code);
    this.around.at(-1)!.passing.set(code, { label, mode });
    return `leaving = ${code}u; break;`;
  }

  private direct(label: IrLabelId, mode: Mode): string | undefined {
    if (mode === "break") return this.around.at(-1)!.label === label ? "break;" : undefined;
    const [loop] = this.around.filter(({ isLoop }) => isLoop).slice(-1);
    return loop?.label === label ? "continue;" : undefined;
  }
}
