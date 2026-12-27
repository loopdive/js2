// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9943) What the language and V8 store in an error, and in an object that gets its `stack`.
import {
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_PREPARE_STACK_TRACE,
  ERROR_STACK,
} from "../../../../runtime/contracts/realm-error-family.js";
import { join, type Known, STRING, UNDEFINED } from "../known.js";
import { argument } from "../objects.js";
import { type Call, first, type Row } from "./calls.js";

/** The `stack` of `holder` is a text, or what the function gives that the file has set to form it. */
function defineStack({ at, in: builtIns }: Call, holder: Known): void {
  const { machine } = builtIns;
  const errors = builtIns.global("Error")!;
  const formed = machine.call(
    machine.read(errors, ERROR_PREPARE_STACK_TRACE, at),
    errors,
    { listed: [holder, builtIns.array(at)] },
    at,
  );
  machine.define(holder, ERROR_STACK, join(STRING, formed));
}

export function fillError(call: Call): void {
  const { machine } = call.in;
  machine.define(call.self, "message", STRING);
  machine.define(call.self, "cause", machine.read(argument(call.args, 1), "cause", call.at));
  defineStack(call, call.self);
}

export const ERRORS: Record<string, Row> = {
  [`Error.${ERROR_CAPTURE_STACK_TRACE}`]: (call) => {
    defineStack(call, first(call));
    return UNDEFINED;
  },
};
