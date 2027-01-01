// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9943) What the language and V8 store in an error, and in an object that gets its `stack`.
import {
  ERROR_CAPTURE_STACK_TRACE,
  ERROR_PREPARE_STACK_TRACE,
  ERROR_STACK,
} from "../../../../runtime/contracts/realm-error-family.js";
import { AFTER_THE_FILE } from "../clock.js";
import { From, isText, join, keep, type Known, open, STRING, UNDEFINED } from "../known.js";
import { argument } from "../objects.js";
import { type Call, first, type Row } from "./calls.js";

/** The constructors that inherit from `Error`. */
export const ERROR_KINDS: ReadonlySet<string> = new Set(
  ["Aggregate", "Eval", "Range", "Reference", "Suppressed", "Syntax", "Type", "URI"].map((kind) => `${kind}Error`),
);

/** The `stack` of `holder` is a text, or what the function gives that the file sets, also later, to form it. */
function defineStack({ at, in: builtIns }: Call, holder: Known): void {
  const { machine } = builtIns;
  const errors = builtIns.global("Error")!;
  const calls = builtIns.arrayAs("call sites", at, [open("call site", at, From.given)]);
  const hook = machine.clock.at(AFTER_THE_FILE, () => machine.read(errors, ERROR_PREPARE_STACK_TRACE, at));
  const formed = machine.call(hook, errors, { listed: [holder, calls] }, at);
  const message = keep(machine.stored(holder, "message", at), isText);
  machine.define(holder, ERROR_STACK, join(STRING, message, formed));
}

export function fillError(call: Call): void {
  const { machine } = call.in;
  machine.define(call.self, "message", join(STRING, keep(argument(call.args, 0), isText)));
  machine.define(call.self, "cause", machine.read(argument(call.args, 1), "cause", call.at));
  defineStack(call, call.self);
}

/** An error that the engine throws, of any kind. */
export function fillThrown(call: Call): void {
  fillError(call);
  const { machine } = call.in;
  const caught = join(machine.thrown, call.self);
  machine.define(call.self, "errors", call.in.arrayAs("errors", call.at, [caught]));
  for (const name of ["error", "suppressed"]) machine.define(call.self, name, caught);
}

export const ERRORS: Record<string, Row> = {
  [`Error.${ERROR_CAPTURE_STACK_TRACE}`]: (call) => {
    defineStack(call, first(call));
    return UNDEFINED;
  },
};
