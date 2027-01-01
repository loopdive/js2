// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";

/** What is known of the values of each function. */
export class Notes<T> {
  readonly #notes = new WeakMap<IrFunctionBuilder, Map<IrValueId, T>>();

  get = (builder: IrFunctionBuilder, value: IrValueId): T | undefined => this.#notes.get(builder)?.get(value);

  set(builder: IrFunctionBuilder, value: IrValueId, note: T): void {
    const known = this.#notes.get(builder);
    if (known) known.set(value, note);
    else this.#notes.set(builder, new Map([[value, note]]));
  }
}
