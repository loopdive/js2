// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the code of a function uses its places. */
import {
  type Body,
  type Call,
  isCall,
  isIntrinsic,
  type Operand,
  type Place,
  placeBehind,
  placeOf,
  type Rvalue,
  type Statement,
  type TypeIndex,
} from "./mir.js";

export interface Uses {
  /** The value there is read or written. */
  value(place: Place): void;
  /** Its address is taken. */
  address(place: Place): void;
  argument(operand: Operand): void;
  /** What a call gives, or undefined for nothing. */
  result(to: Place | undefined): void;
  transmute(from: Operand, to: TypeIndex): void;
}

export function visitUses({ blocks }: Body, typeOf: (operand: Operand) => TypeIndex, uses: Uses): void {
  const read = (operand: Operand): void => {
    const place = placeOf(operand);
    if (place) uses.value(place);
    else if (typeof operand === "string") return;
    else if ("load" in operand) read(operand.load);
    else if ("addressOf" in operand) uses.address(operand.addressOf);
  };
  const call = ({ arguments: args, to }: Pick<Call, "arguments" | "to">): void => {
    args.forEach(read);
    args.forEach(uses.argument);
    if (to) uses.value(to);
    uses.result(to);
  };
  const assign = (to: Place, value: Rvalue): void => {
    if ("parts" in value) {
      for (const [offset, part] of value.parts) {
        read(part);
        uses.value(placeBehind(to, offset, typeOf(part)));
      }
      return;
    }
    uses.value(to);
    if ("addressOf" in value) uses.address(value.addressOf);
    else if ("tag" in value) uses.value(value.tag);
    else if ("binary" in value) [value.left, value.right].forEach(read);
    else if ("transmute" in value) {
      read(value.transmute);
      uses.transmute(value.transmute, to.type);
    } else read(operandOf(value));
  };
  const visit = (statement: Statement): void => {
    if (isCall(statement)) {
      if ("callPointer" in statement) read(statement.callPointer);
      call(statement);
    } else if (isIntrinsic(statement)) call(statement);
    else if ("assert" in statement) {
      read(statement.assert);
      call(statement.panic);
    } else if ("dropDyn" in statement) uses.address(statement.dropDyn.addressOf);
    else if ("to" in statement) assign(statement.to, statement.value);
  };
  for (const block of blocks) {
    block?.code.forEach(visit);
    if (block && typeof block.end === "object" && "switch" in block.end) read(block.end.switch);
  }
}

function operandOf(
  value: Extract<Rvalue, { use: Operand } | { repeat: Operand } | { cast: Operand } | { unary: string }>,
) {
  if ("use" in value) return value.use;
  if ("repeat" in value) return value.repeat;
  return "cast" in value ? value.cast : value.operand;
}
