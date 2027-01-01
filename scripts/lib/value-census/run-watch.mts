// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) How a run hands its values to those that watch them: the calls that stand around the expressions of the
// program's text, and the functions that these calls reach.
import { ts } from "../../../src/ts-api.ts";
import { isProxy } from "../run-lookup.mts";
import type { Wrap } from "../wrapped-source.mts";
import { HOLDS, type Probe, SEE, SEE_BEFORE, SEE_FIRST, UNTOLD, type Watch } from "./probes.mts";

/**
 * A call around an expression binds as tightly as the expression where it stands, except as the constructor of `new`.
 * Parentheses everywhere would make a call of what a line before ends with, where that line has no semicolon.
 */
function around(node: ts.Node, call: string): Wrap {
  const isConstructor = ts.isNewExpression(node.parent) && node.parent.expression === node;
  const [open, close] = isConstructor ? ["(", ")"] : ["", ""];
  return { node, before: `${open}${call}(`, after: `))${close}` };
}

const PROXY = "is a proxy, of which the answers claim nothing";

/** `index`: that of the watch among all of the run. */
export function wrapsOf(watch: Watch, index: number): Wrap[] {
  const { at, read, first } = watch;
  // The name is read as an argument, before the expression that comes after it: its value is what the call gives.
  if (read?.when === "before") return [{ node: at, before: `${SEE_BEFORE}(${index},${read.name},`, after: ")" }];
  const text = read && `${SEE}(${index},${read.name});`;
  if (text)
    return [read.when === "end" ? { node: at, before: "", after: `;${text}` } : { node: at, before: text, after: "" }];
  return [...(first ? [around(first, `${SEE_FIRST}(${index},`)] : []), around(at, `${SEE}(${index},`)];
}

/** `given`: what the call is to give, where that is not the value which it hands over. */
type Hook = (index: number, value: unknown, given?: unknown) => unknown;

export interface Watching {
  /** What the program calls, by the names that it has them under. */
  readonly hooks: Readonly<Record<string, Hook>>;
  /** How many values each probe looked at, and how many came to it after the most that it looks at. */
  readonly seen: readonly number[];
  readonly skipped: readonly number[];
  /** The probes of which a value could have broken the claim. */
  readonly decided: ReadonlySet<number>;
}

export interface Told {
  wrong(probe: Probe, said: string): void;
  /** The check itself threw, which must not reach the program. */
  threw(watch: Watch, error: unknown): void;
}

/** `most`: how many values of one probe are looked at. A recorder notes each of its values. */
export function watching(watches: readonly Watch[], most: number, told: Told): Watching {
  const seen = watches.map(() => 0);
  const skipped = watches.map(() => 0);
  /** The values that come with a later one, for each watch: an access in its own key waits further down. */
  const firsts = watches.map((): unknown[] => []);
  const decided = new Set<number>();
  const isTaken = (index: number): boolean => "note" in watches[index]! || seen[index]! < most;
  const look = (index: number, probe: Probe, value: unknown, first: unknown): void => {
    seen[index]!++;
    // Only its traps say what a proxy is, so the answers claim nothing of one: where one gets to a claim, that is
    // broken, and no look at the proxy runs its traps a second time.
    const said = isProxy(value) || isProxy(first) ? PROXY : probe.see(value, first);
    if (said !== UNTOLD) decided.add(index);
    if (said !== UNTOLD && said !== HOLDS) told.wrong(probe, said);
  };
  const see: Hook = (index, value) => {
    const watch = watches[index]!;
    if (!isTaken(index)) {
      skipped[index]!++;
      return value;
    }
    const first = watch.first && firsts[index]!.pop();
    try {
      if ("note" in watch) watch.note(value, first);
      else look(index, watch, value, first);
    } catch (error) {
      told.threw(watch, error);
    }
    return value;
  };
  const seeFirst: Hook = (index, value) => {
    if (isTaken(index)) firsts[index]!.push(value);
    return value;
  };
  const seeBefore: Hook = (index, value, given) => {
    see(index, value);
    return given;
  };
  return { hooks: { [SEE]: see, [SEE_FIRST]: seeFirst, [SEE_BEFORE]: seeBefore }, seen, skipped, decided };
}
