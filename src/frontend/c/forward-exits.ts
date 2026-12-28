// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A forward goto to a function-level label leaves a block ending just before that label. */
import { refuse } from "./diagnostics.js";
import type { Statement } from "./syntax.js";
import type { Token } from "./tokens.js";

type Jump = Extract<Statement, { kind: "goto" }>;

export class ForwardExits {
  private readonly statements: Statement[] = [];
  private readonly pending = new Map<string, Jump>();
  private readonly seen = new Set<string>();
  private start = 0;

  jump(label: string, { position }: Token): Jump {
    if (this.seen.has(label)) refuse(`backward goto to ${label} is not supported`, { position });
    if (!this.pending.size) this.start = this.statements.length;
    const jump = { kind: "goto", label, position } as const;
    this.pending.set(label, jump);
    return jump;
  }

  append(statement: Statement): void {
    // An initializer skipped by a jump cannot supply a value outside the new IR block.
    if (this.pending.size && statement.kind === "declaration")
      refuse("goto across a declaration is not supported", statement);
    this.statements.push(statement);
  }

  label({ text, position }: Token): void {
    if (this.seen.has(text)) refuse(`duplicate label ${text}`, { position });
    this.seen.add(text);
    if (!this.pending.delete(text)) return;
    // Overlapping exits share the earliest start. Each later label encloses the earlier block.
    const statements = this.statements.splice(this.start);
    this.statements.push({ kind: "block", exit: text, statements, position });
  }

  finish(): Statement[] {
    for (const jump of this.pending.values()) refuse(`goto to undefined label ${jump.label}`, jump);
    return this.statements;
  }
}
