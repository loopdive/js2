// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) What a function of the language does that a key which is not spelled leads to: all that any of them can do,
// at once. The tables describe each by itself, but running all of them for each such call takes too long.
import type { BuiltIns } from "../built-ins.js";
import type { Cell } from "../growth.js";
import {
  BOOLEAN,
  From,
  isPrimitive,
  join,
  keep,
  type Known,
  NUMBER,
  objectsOf,
  open,
  STRING,
  UNDEFINED,
} from "../known.js";
import { ANY, argumentsFrom } from "../objects.js";
import type { Call } from "./calls.js";

/** Ends the path of the object that stands for all functions of another. */
export const ANY_FUNCTION = ".[?]";

/** One place that calls such functions: they share what they get and give there. */
interface Site {
  readonly passed: Cell;
  /** What a method runs on, and what a function such as `Object.assign` changes. */
  readonly changed: Cell;
  readonly result: Cell;
  /** How much was known when it ran last. */
  growth: number;
}

export class AnyFunctions {
  readonly #sites = new Map<Cell, Site>();

  constructor(private readonly builtIns: BuiltIns) {}

  /** `path` is that of the object which stands for the functions. */
  call(path: string, { self, args, at }: Call): Known {
    const site = this.#siteOf(at);
    const given = argumentsFrom(args, 0);
    const isMethod = path.endsWith(`.prototype${ANY_FUNCTION}`);
    site.passed.add(isMethod ? join(self, given) : given);
    site.changed.add(keep(isMethod ? self : given, (type) => !isPrimitive(type)));
    if (path.startsWith("Function.")) site.result.add(open("what a text gives as code", at, From.code));
    // A function that it calls can be such a function too: the next round goes on from there.
    const { growth, clock } = this.builtIns.machine;
    if (site.growth !== growth.count) {
      site.growth = growth.count;
      clock.at(clock.now, () => this.#run(site, at));
    }
    return site.result;
  }

  #siteOf(at: Call["at"]): Site {
    const { machine } = this.builtIns;
    const result = machine.cellAt(at, "any function");
    if (!this.#sites.has(result))
      this.#sites.set(result, { passed: machine.cell(), changed: machine.cell(), result, growth: -1 });
    return this.#sites.get(result)!;
  }

  #run({ passed, changed, result }: Site, at: Call["at"]): void {
    const { machine } = this.builtIns;
    const { outside } = machine;
    const objects = keep(passed, (type) => !isPrimitive(type));
    outside.handOutLoose(objects);
    const held = machine.stored(objects, ANY, at);
    // `call`, `apply`, `bind`, and all that takes a callback.
    const functions: Known = { types: new Set(objectsOf(objects).filter(({ code }) => code !== undefined)) };
    const args = { listed: [], more: join(passed, held) };
    const results = machine.call(functions, join(passed, outside.anything), args, at);
    // `push`, `set` and `Object.assign` store what they get, and `__defineGetter__` what a function gives.
    machine.store(changed, ANY, join(passed, held, results));
    const array = this.builtIns.array(at, passed, held, results);
    const above = machine.above(objects, at);
    result.add(join(passed, held, results, array, above, STRING, NUMBER, BOOLEAN, UNDEFINED));
  }
}
