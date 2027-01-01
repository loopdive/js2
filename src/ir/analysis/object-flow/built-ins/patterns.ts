// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10885) The pattern of each RegExp that the program makes, where that is known, and what it finds in known texts:
 * `/\.(\w+)$/.exec(".position")` gives "position" and nothing else.
 */
import { exactly, join, type Known, keep, objectsOf, only, STRING, UNDEFINED } from "../known.js";
import type { Machine } from "../machine.js";
import { type AbstractObject, Cell } from "../objects.js";
import { madeOfTexts } from "../texts.js";
import { type Call, first } from "./calls.js";

interface Pattern {
  readonly source: Cell;
  readonly flags: Cell;
}

/** A pattern that tries every way to split a text takes twice as long for each further character. */
const LONGEST_SEARCHED = 24;

/** What the engine finds, or undefined where that is not asked or it does not know the pattern, being older than the program. */
function found(source: string, flags: string, text: string): RegExpExecArray | null | undefined {
  // One that goes on where it ended before finds something else each time.
  if (/[gy]/.test(flags) || text.length > LONGEST_SEARCHED) return undefined;
  try {
    return new RegExp(source, flags).exec(text);
  } catch {
    return undefined;
  }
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

  /** What `make` gives for each pattern that `self` can have and, with one, each text that `given` can be. */
  #each(
    self: Known,
    given: readonly Known[],
    make: (source: string, flags: string, text: string) => Known,
  ): Known | undefined {
    const patterns = objectsOf(self).map((object) => this.#of.get(object));
    if (self.open || patterns.length === 0 || patterns.length < self.types.size) return undefined;
    const results = patterns.map(
      (pattern) =>
        pattern &&
        madeOfTexts([pattern.source, pattern.flags, ...given], (source, flags, text) => make(source!, flags!, text!)),
    );
    return results.includes(undefined) ? undefined : join(...(results as Known[]));
  }

  /** `self.source`. */
  sourceOf(self: Known): Known {
    const sourceOf = (source: string, flags: string): Known => {
      try {
        return this.machine.leadingKeys.made(new RegExp(source, flags).source);
      } catch {
        return STRING;
      }
    };
    return this.#each(self, [], sourceOf) ?? STRING;
  }

  /** `self.exec(text)` for known texts. */
  exec(call: Call): Known | undefined {
    const { self, at, in: builtIns } = call;
    let isKnown = true;
    const matches: RegExpExecArray[] = [];
    const result = this.#each(self, [first(call)], (source, flags, text) => {
      const match = found(source, flags, text);
      isKnown &&= match !== undefined;
      if (match) matches.push(match);
      return only(match ? "object" : "null");
    });
    if (!result || !isKnown) return undefined;
    const isMissed = result.types.has("null") ? only("null") : undefined;
    if (matches.length === 0) return isMissed ?? join();
    const parts = Array.from({ length: Math.max(...matches.map(({ length }) => length)) }, (_, index) =>
      join(
        ...matches.map((match) =>
          match[index] === undefined ? UNDEFINED : this.machine.leadingKeys.made(match[index]!),
        ),
      ),
    );
    return join(builtIns.match(at, parts), isMissed ?? join());
  }
}
