// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8838) Which source node each instruction comes from and (#8839) which type the lowering gives an expression or a
// declared name, recorded while a tool asks for it (`record`). Unlike the
// source-map capture (`IrSourceMapCaptureRequest`), which refuses a program with one unmapped instruction, this takes
// any program: an instruction outside every traced node simply has no position. (#9194) A compile turns it on for a
// source map and (#9476) for its performance report.

import type { IrSiteId, IrType } from "../core/nodes.js";

/** What a trace reads of a syntax node; the builder, which asks for positions, does not depend on TypeScript. */
interface SourceNode {
  /** Negative for a node the compiler made up, which has no place in the source. */
  readonly pos: number;
  getStart(): number;
  getSourceFile(): {
    readonly fileName: string;
    getLineAndCharacterOfPosition(offset: number): { line: number; character: number };
  };
}

type TypeObserver = (node: SourceNode, type: IrType) => void;

class LoweringTrace {
  private running = false;
  private observe: TypeObserver | undefined;
  /** The innermost traced node around the emission. */
  private node: SourceNode | undefined;
  private position: IrSiteId | undefined;

  /** `emitted` at the node being lowered, unless it names a position itself or nothing is recorded. */
  placed<T extends { readonly site?: IrSiteId }>(emitted: T): T {
    if (!this.node || emitted.site !== undefined) return emitted;
    if (!this.position) {
      const source = this.node.getSourceFile();
      const { line, character } = source.getLineAndCharacterOfPosition(this.node.getStart());
      this.position = { file: source.fileName, line: line + 1, column: character };
    }
    return { ...emitted, site: this.position };
  }

  /** Whether `node` still has to be entered. A lowering function asks this first and calls itself again inside. */
  misses(node: SourceNode): boolean {
    return this.running && this.node !== node && node.pos >= 0;
  }

  within<T>(node: SourceNode, run: () => T): T {
    const { node: outer, position } = this;
    this.node = node;
    this.position = undefined;
    try {
      return run();
    } finally {
      this.node = outer;
      this.position = position;
    }
  }

  /** `within` for an expression, whose value's type the observer gets. */
  value<V>(node: SourceNode, values: { typeOf(value: V): IrType }, run: () => V): V {
    const value = this.within(node, run);
    this.typed(node, values.typeOf(value));
    return value;
  }

  /** The type `node`, an expression or a declaration, is held in. */
  typed(node: SourceNode, type: IrType): void {
    this.observe?.(node, type);
  }

  /** Runs a preparation with positions on every instruction of the bodies it lowers, and reports types to `observe`. */
  record<T>(run: () => T, observe?: TypeObserver): T {
    const { running, observe: outer } = this;
    this.running = true;
    this.observe = observe;
    try {
      return run();
    } finally {
      this.running = running;
      this.observe = outer;
    }
  }
}

export const loweringTrace = new LoweringTrace();
