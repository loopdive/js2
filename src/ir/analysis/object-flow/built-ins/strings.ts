// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869) What the functions of strings and regular expressions give and call.
import { madeOfTexts } from "../texts.js";
import { RE_FLAGS } from "../../../../runtime/contracts/regexp-bytecode.js";
import { From, join, type Known, WHOLE, only, open, STRING, UNDEFINED } from "../known.js";
import { argument, argumentsFrom, SYMBOL } from "../objects.js";
import { type Call, callAdded, first, GETTER, type Row } from "./calls.js";

/** What the method of a string gives, unless its argument finds a method of the file for it. */
const unlessDelegated =
  (row: (call: Call) => Known) =>
  (call: Call): Known => {
    const { self, args } = call;
    const pattern = first(call);
    return join(
      row(call),
      callAdded(call, pattern, SYMBOL, { listed: [self, ...args.listed.slice(1)], more: args.more }),
      callAdded(call, pattern, "exec", { listed: [STRING] }),
    );
  };

/** The methods that make a text of nothing but texts, and always the same one. */
const OF_TEXTS =
  /^String\.prototype\.(concat|replace(All)?|to(LowerCase|String|UpperCase|WellFormed)|trim(End|Start)?|valueOf)$/;

/** (#10885) What such a method gives for the few texts that it can get. */
export function madeByMethod(path: string, { self, args, in: { machine } }: Call): Known | undefined {
  const name = OF_TEXTS.exec(path)?.[1] as "concat" | undefined;
  if (!name || args.more) return undefined;
  const make = (text: string, ...others: string[]): Known => machine.leadingKeys.made(text[name](...others));
  return madeOfTexts([self, ...args.listed], make);
}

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

export const STRINGS: Record<string, Row> = {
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
  "RegExp.prototype.exec": (call) => call.in.patterns.exec(call) ?? matches(call),
  "RegExp.prototype.compile": ({ self, in: { patterns } }) => {
    patterns.forget(self);
    return self;
  },
  [`${GETTER}RegExp.prototype.source`]: ({ self, in: { patterns } }) => patterns.sourceOf(self),
};
