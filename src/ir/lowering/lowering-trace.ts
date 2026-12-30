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
  readonly end: number;
  getStart(): number;
  getSourceFile(): {
    readonly fileName: string;
    getLineAndCharacterOfPosition(offset: number): { line: number; character: number };
  };
}

/** Gets the type of each expression and declaration. */
export type TypeObserver = (node: SourceNode, type: IrType) => void;

interface TraceOptions {
  readonly observe?: TypeObserver;
  /** (#9864) Gets the places that may change the methods of a string. */
  readonly observeStringMethods?: (places: readonly SourceNode[]) => void;
  /** (#9513) Whether the emitted code keeps the positions, for a source map. */
  readonly placesCode?: boolean;
}

class LoweringTrace {
  private running = false;
  private options: TraceOptions = {};
  /** The innermost traced node around the emission. */
  private node: SourceNode | undefined;
  /** Where that says it is. */
  private place: SourceNode | undefined;
  private position: IrSiteId | undefined;

  /** `emitted` at the node being lowered, unless it names a position itself or nothing is recorded. */
  placed<T extends { readonly site?: IrSiteId }>(emitted: T): T {
    if (!this.place || emitted.site !== undefined) return emitted;
    if (!this.position) {
      const source = this.place.getSourceFile();
      const { line, character } = source.getLineAndCharacterOfPosition(this.place.getStart());
      this.position = { file: source.fileName, line: line + 1, column: character, end: this.place.end };
    }
    return { ...emitted, site: this.position };
  }

  /** Whether `node` still has to be entered. A lowering function asks this first and calls itself again inside. */
  misses(node: SourceNode): boolean {
    return this.running && this.node !== node && node.pos >= 0;
  }

  /** `place` is the expression of a statement that is nothing else. */
  within<T>(node: SourceNode, run: () => T, place = node): T {
    const { node: outer, place: outerPlace, position } = this;
    this.node = node;
    this.place = place;
    this.position = undefined;
    try {
      return run();
    } finally {
      this.node = outer;
      this.place = outerPlace;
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
    this.options.observe?.(node, type);
  }

  /** The program may change `String.prototype` at `places`, or nowhere. */
  changesStringMethods(places: readonly SourceNode[]): void {
    this.options.observeStringMethods?.(places);
  }

  get recording(): boolean {
    return this.running;
  }

  get placesCode(): boolean {
    return this.options.placesCode === true;
  }

  /** Runs a preparation with positions on every instruction of the bodies it lowers. */
  record<T>(run: () => T, options: TraceOptions = {}): T {
    const { running, options: outer } = this;
    this.running = true;
    this.options = options;
    try {
      return run();
    } finally {
      this.running = running;
      this.options = outer;
    }
  }
}

export const loweringTrace = new LoweringTrace();
