// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9249) The setters of the two accessors of %Iterator.prototype% (§27.1.4.1, §27.1.4.14). */
import { ITERATOR_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { ITERATOR_PROTOTYPE_ACCESSORS } from "../../shared/contracts/iterator-members.js";
import type { Algorithm } from "./dynamic-builtin-methods.js";
import { paddedArguments } from "./dynamic-object-statics.js";
import { namedKey } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { Arm } from "./dynamic-value-chains.js";
import { prototypeIgnoringSetter } from "./prototype-ignoring-setter.js";

export const iteratorSetter =
  (name: (typeof ITERATOR_PROTOTYPE_ACCESSORS)[number][0]): Algorithm =>
  (b, call, result) => {
    const padded = paddedArguments(b, call.instr, call.args, 1);
    const symbol = b.fresh();
    const key =
      name === "constructor" ? namedKey(b, name) : { key: symbol, instrs: wellKnownSymbol(b, "toStringTag", symbol) };
    const home: Arm = (r) => b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, r);
    return [...padded.instrs, ...prototypeIgnoringSetter(b, call, home, { name, ...key }, padded.values[0]!)(result)];
  };
