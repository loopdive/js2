// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of strings and regular expressions give and call.
import { From, join, type Known, NUMBER, objectsOf, only, open, ownObjects, STRING, UNDEFINED } from "../known.js";
import { argument, argumentsFrom, SYMBOL } from "../objects.js";
import { type Call, first, type Row } from "./calls.js";

/** What the method of a string gives, unless its argument brings a method of its own for it. */
const unlessDelegated =
  (row: (call: Call) => Known): Row =>
  (call) => {
    const { self, args, at } = call;
    const { machine } = call.in;
    const delegates = objectsOf(first(call)).map((object) => {
      const method = machine.read(only(object), SYMBOL, at);
      const own = object.name === "RegExp" ? only(...ownObjects(method)) : method;
      const exec = only(...ownObjects(machine.stored(only(object), "exec", at)));
      return join(
        machine.call(own, only(object), { listed: [self, ...args.listed.slice(1)], more: args.more }, at),
        machine.call(exec, only(object), { listed: [STRING] }, at),
      );
    });
    return join(row(call), ...delegates);
  };

const matches = ({ at, in: builtIns }: Call): Known => join(builtIns.match(at), only("null"));

const replace = ({ args, at, in: { machine } }: Call): Known => {
  const more = join(only("string", "number", "undefined"), open("groups of a match", at, From.given));
  machine.call(argument(args, 1), UNDEFINED, { listed: [STRING], more }, at);
  return STRING;
};

export const STRINGS: Record<string, Row> = {
  "String.prototype.split": unlessDelegated((call) => call.in.array(call.at, only("string", "undefined"))),
  "String.prototype.search": unlessDelegated(() => NUMBER),
  "String.prototype.match": unlessDelegated(matches),
  "String.prototype.matchAll": unlessDelegated(({ at, in: builtIns }) => builtIns.iterator(at, builtIns.match(at))),
  "String.prototype.replace": unlessDelegated(replace),
  "String.prototype.replaceAll": unlessDelegated(replace),
  "String.raw": (call) => {
    call.in.readAll(first(call), call.at);
    call.in.machine.convert(argumentsFrom(call.args, 1), "part of a text", call.at);
    return STRING;
  },
  "RegExp.prototype.exec": matches,
};
