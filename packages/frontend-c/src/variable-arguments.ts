// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a function gets the arguments behind its named ones: one after the other in the frame of its caller. */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { CValue } from "./code.js";
import { refuse } from "./diagnostics.js";
import { ARGUMENT_SIZE } from "./frame.js";
import type { FunctionBody } from "./lower-function.js";
import { type Place, read, write } from "./places.js";
import type { Node } from "./syntax.js";
import { type CType, describe, DOUBLE, FLOAT, isScalar, promoted } from "./types.js";

/** Answers their address. */
export function putArguments(body: FunctionBody, given: readonly CValue[], at: Node): IrValueId {
  const { code } = body;
  if (given.length === 0) return code.word(0);
  const address = body.frameBase;
  given.forEach((value, index) => {
    if (!isScalar(value.type)) refuse(`${describe(value.type)} cannot be one of any number of arguments`, at);
    const type = value.type === FLOAT ? DOUBLE : value.type.kind === "integer" ? promoted(value.type) : value.type;
    write(code, { type, address, offset: index * ARGUMENT_SIZE }, value, at);
  });
  return address;
}

/** `va_arg`: the value that `list` points at, which points at the next one then. */
export function nextArgument({ code }: FunctionBody, list: Place, type: CType, at: Node): CValue {
  const { id: address } = read(code, list, at);
  write(code, list, { type: list.type, id: code.words("i32.add", address, code.word(ARGUMENT_SIZE)) }, at);
  return read(code, { type, address, offset: 0 }, at);
}
