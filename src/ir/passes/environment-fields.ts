// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrType, IrValueId } from "../nodes.js";
import { preparedIrTypeKey } from "../program/abi-signatures.js";

/** What a new environment captures: each value once, unless two closures want it in different types. */
export class EnvironmentFields {
  readonly types: IrType[] = [];
  readonly captures: IrValueId[] = [];
  readonly #positions = new Map<IrValueId, number>();

  indexOf(value: IrValueId, type: IrType): number {
    const known = this.#positions.get(value);
    if (known !== undefined && preparedIrTypeKey(this.types[known]!) === preparedIrTypeKey(type)) return known;
    this.#positions.set(value, this.types.length);
    this.captures.push(value);
    return this.types.push(type) - 1;
  }
}
