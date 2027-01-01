// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of strings and regular expressions give and call.
import { RE_FLAGS } from "../../../../runtime/contracts/regexp-bytecode.js";
import { ts as api } from "../../../../ts-api.js";
import { CHARACTER, From, join, type Known, only, open, STRING, UNDEFINED, WHOLE } from "../known.js";
import { isSteadyPlace, placeOfUnit } from "../characters.js";
import { argument, argumentsFrom, SYMBOL } from "../objects.js";
import { type Call, callAdded, first, type Row } from "./calls.js";

/** What the method of a string gives, unless its argument finds a method of the file for it. */
const unlessDelegated =
  (row: (call: Call) => Known): Row =>
  (call) => {
    const { self, args } = call;
    const pattern = first(call);
    return join(
      row(call),
      callAdded(call, pattern, SYMBOL, { listed: [self, ...args.listed.slice(1)], more: args.more }),
      callAdded(call, pattern, "exec", { listed: [STRING] }),
    );
  };

const matches = ({ at, in: builtIns }: Call): Known => join(builtIns.match(at), only("null"));

/** (§22.2.6.4) Each flag is an ordinary read on the receiver, even when the getter came from a descriptor. */
export function regExpFlags({ self, at, in: { machine } }: Call): Known {
  for (const [name] of RE_FLAGS) machine.read(self, name, at);
  return STRING;
}

const replace = ({ args, at, in: { machine } }: Call): Known => {
  const more = join(only("string", "number", "undefined"), open("groups of a match", at, From.given));
  const parts = machine.call(argument(args, 1), UNDEFINED, { listed: [STRING], more }, at);
  machine.convert(parts, "part of a text", at);
  machine.leadingKeys.lose(parts, true);
  return STRING;
};

/**
 * (#10985) What a method gives that cuts a part out of a text: no more than a unit where the call spells that. A bound
 * method can have more arguments than the call spells.
 */
const cut =
  (method: string): Row =>
  ({ args: { listed, more }, at, in: { machine } }) => {
    const isSpelled = api.isCallExpression(at) && !more && listed.length === at.arguments.length;
    const place = isSpelled ? placeOfUnit(at, method) : undefined;
    return place && isSteadyPlace(place, machine) ? CHARACTER : STRING;
  };

const ofCodes = ({ args: { listed, more } }: Call): Known => (listed.length < 2 && !more ? CHARACTER : STRING);

export const STRINGS: Record<string, Row> = {
  ...Object.fromEntries(["slice", "substr", "substring"].map((name) => [`String.prototype.${name}`, cut(name)])),
  "String.prototype.charAt": CHARACTER,
  "String.prototype.at": join(CHARACTER, UNDEFINED),
  "String.fromCharCode": ofCodes,
  "String.prototype.split": unlessDelegated((call) => call.in.array(call.at, only("string", "undefined"))),
  "String.prototype.search": unlessDelegated(() => WHOLE),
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
