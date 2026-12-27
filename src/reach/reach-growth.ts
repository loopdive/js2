// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9859) Whether the packages of a program reach more than a list of them that someone has accepted. */
import { isOpenEnded } from "./capabilities.js";
import type { CodeReach, PackageReach, UnknownReach } from "./package-reach.js";

export interface ReachGrowth {
  readonly name: string;
  /** The version in the program now. */
  readonly version: string;
  readonly added: readonly string[];
}

const unknownLine = ({ what, at, places }: UnknownReach): string =>
  `unknown: ${what}${at === undefined ? "" : ` (${at}${places > 1 ? ` and ${places - 1} more` : ""})`}`;

/** The list as text. */
export const linesOf = ({ reaches, unknown }: CodeReach): string[] => [...reaches, ...unknown.map(unknownLine)];

/** Then no list tells what a change of the code adds. */
const isIncomplete = ({ reaches, unknown }: PackageReach): boolean => unknown.length > 0 || reaches.some(isOpenEnded);

function addedTo(accepted: PackageReach | undefined, now: PackageReach): string[] {
  const added = now.reaches.filter((reach) => !accepted?.reaches.includes(reach)) as string[];
  if (now.unknown.length > 0 && !accepted?.unknown.length) added.push(...now.unknown.map(unknownLine));
  if (added.length === 0 && accepted && accepted.digest !== now.digest && isIncomplete(now))
    added.push("unknown: its code has changed, and js2 cannot tell what all of it reaches");
  return added;
}

/** What each package reaches that the list does not have. One that is new and reaches nothing is no growth. */
export function reachGrowth(accepted: readonly PackageReach[], now: readonly PackageReach[]): ReachGrowth[] {
  const before = new Map(accepted.map((each) => [each.name, each]));
  return now
    .map((each) => ({ name: each.name, version: each.version, added: addedTo(before.get(each.name), each) }))
    .filter(({ added }) => added.length > 0);
}
