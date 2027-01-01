// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10885) The pattern of each RegExp that the program makes, where that is known, and what it finds in known texts:
 * `/\.(\w+)$/.exec(".position")` gives "position" and nothing else.
 */
import { compileStaticRegExpPair, staticRegExpPairSyntaxError } from "../../../../regexp-compiler/static-pair.js";
import { isSoonSearched } from "../../../../runtime/contracts/regexp-step-bound.js";
import { exactly, join, type Known, keep, NONE, objectsOf, only, STRING, UNDEFINED } from "../known.js";
import type { Machine } from "../machine.js";
import { type AbstractObject, Cell } from "../objects.js";
import { madeOfTexts } from "../texts.js";
import { type Call, first } from "./calls.js";

interface Pattern {
  readonly source: Cell;
  readonly flags: Cell;
}

/** What a search may take, as some patterns try every way to split a text. */
const MOST_STEPS = 100_000;

/** The pattern, where the engine that runs the compiler has its syntax: js2 knows more, as `\z`. */
function patternOf(source: string, flags: string): RegExp | undefined {
  try {
    return new RegExp(source, flags);
  } catch {
    return undefined;
  }
}

/** What the engine finds, or undefined where that is not asked: it does not know the pattern, or may search for long. */
function found(source: string, flags: string, text: string): RegExpExecArray | null | undefined {
  // One that goes on where it ended before finds something else each time.
  if (/[gy]/.test(flags) || staticRegExpPairSyntaxError(source, flags) !== null) return undefined;
  const build = compileStaticRegExpPair(source, flags);
  const isSoonDone = "program" in build && isSoonSearched(build.program, text, MOST_STEPS);
  return isSoonDone ? patternOf(source, flags)?.exec(text) : undefined;
}

export class Patterns {
  readonly #of = new Map<AbstractObject, Pattern>();
  readonly #forgotten = new Set<AbstractObject>();

  constructor(private readonly machine: Pick<Machine, "growth" | "leadingKeys">) {}

  /** `new RegExp` runs on `self` with these. */
  note(self: Known, source: Known, flags: Known): void {
    for (const object of objectsOf(self)) {
      const pattern = this.#patternOf(object);
      pattern.source.add(objectsOf(source).length > 0 || this.#forgotten.has(object) ? STRING : source);
      pattern.flags.add(
        flags.types.has("undefined")
          ? join(
              only(exactly("")),
              keep(flags, (type) => type !== "undefined"),
            )
          : flags,
      );
    }
  }

  /** `compile` can give these another pattern, also those that get their first one later. */
  forget(self: Known): void {
    for (const object of objectsOf(self)) {
      this.#forgotten.add(object);
      this.#of.get(object)?.source.add(STRING);
    }
  }

  #patternOf(object: AbstractObject): Pattern {
    const known = this.#of.get(object);
    if (known) return known;
    const made = { source: new Cell(this.machine.growth), flags: new Cell(this.machine.growth) };
    this.#of.set(object, made);
    return made;
  }

  /** What `make` gives for each pattern that `self` can have and each text that `given` can be. */
  #each(self: Known, given: Known, make: (source: string, flags: string, text: string) => Known): Known | undefined {
    const patterns = objectsOf(self).map((object) => this.#of.get(object));
    if (self.open || patterns.length === 0 || patterns.length < self.types.size) return undefined;
    const results = patterns.map(
      (pattern) =>
        pattern &&
        madeOfTexts([pattern.source, pattern.flags, given], (source, flags, text) => make(source!, flags!, text!)),
    );
    return results.includes(undefined) ? undefined : join(...(results as Known[]));
  }

  /** `self.source`. */
  sourceOf(self: Known): Known {
    const sourceOf = (source: string, flags: string): Known => {
      const pattern = patternOf(source, flags);
      return pattern ? this.machine.leadingKeys.made(pattern.source) : STRING;
    };
    return this.#each(self, only(exactly("")), sourceOf) ?? STRING;
  }

  /** `self.exec(text)` for known texts. */
  exec(call: Call): Known | undefined {
    const { self, at, in: builtIns } = call;
    const matches: (RegExpExecArray | null | undefined)[] = [];
    const isKnown = this.#each(self, first(call), (source, flags, text) => {
      matches.push(found(source, flags, text));
      return NONE;
    });
    if (!isKnown || matches.includes(undefined)) return undefined;
    const hits = matches.filter((match) => !!match);
    const missed = hits.length < matches.length ? only("null") : NONE;
    if (hits.length === 0) return missed;
    const partOf = (text: string | undefined): Known =>
      text === undefined ? UNDEFINED : this.machine.leadingKeys.made(text);
    const length = Math.max(...hits.map((match) => match.length));
    const parts = Array.from({ length }, (_, index) => join(...hits.map((match) => partOf(match[index]))));
    return join(builtIns.match(at, parts), missed);
  }
}
