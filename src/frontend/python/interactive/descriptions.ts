// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's texts for objects that have none of their own, such as `<function area at 0x7f0000000010>`. */
import { isType, type Value } from "../staged/values.js";

const FIRST_ADDRESS = 0x7f0000000000;
const SIZE = 0x10;

/** The others are classes in Python, such as `enumerate`, or methods. */
const FUNCTIONS: ReadonlySet<string> = new Set(
  "abs all any callable chr delattr getattr hasattr isinstance issubclass iter len max min next ord print repr round setattr sorted sum".split(
    " ",
  ),
);

export class Descriptions {
  private readonly addresses = new WeakMap<object, number>();
  private count = 0;

  of(value: Value): string | undefined {
    switch (value.kind) {
      case "instance":
        return value.type.isFromLibrary
          ? undefined
          : `<__main__.${value.type.qualifiedName} object at ${this.addressOf(value)}>`;
      case "function":
        if (value.scope.module.isLibrary) return undefined;
        return `<function ${value.qualifiedName} at ${this.addressOf(value)}>`;
      case "class":
        return value.isFromLibrary || value.name === "object" ? undefined : `<class '__main__.${value.qualifiedName}'>`;
      case "builtin":
        if (isType(value)) return `<class '${value.name}'>`;
        return FUNCTIONS.has(value.name) ? `<built-in function ${value.name}>` : undefined;
      case "ellipsis":
        return "Ellipsis";
      default:
        return undefined;
    }
  }

  private addressOf(value: object): string {
    let address = this.addresses.get(value);
    if (address === undefined) this.addresses.set(value, (address = FIRST_ADDRESS + ++this.count * SIZE));
    return `0x${address.toString(16)}`;
  }
}
