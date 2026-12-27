// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9859) `--reach`, `--accept-reach` and `--check-reach`: the list of what each npm package reaches, and its file. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { CompileOptions } from "./index.js";
import type { PackageReach } from "./reach/package-reach.js";
import { reachGrowth } from "./reach/reach-growth.js";

/** The file is meant to be read and to be kept with the source. */
interface AcceptedReach {
  readonly format: 1;
  /** Whether the list holds only for a build with `--guard-keys`. */
  readonly guardKeys: boolean;
  readonly packages: readonly PackageReach[];
}

export interface ReachRequest {
  readonly action: "print" | "accept" | "check";
  /** Of the accepted list. */
  readonly file?: string;
}

const REQUESTS = { "--reach": "print", "--accept-reach": "accept", "--check-reach": "check" } as const;

/** The request in `option`, or in `option=file`; `next` gives the argument that follows. A string is an error. */
export function reachRequest(argument: string, next: () => string | undefined): ReachRequest | string | undefined {
  const [option, given] = argument.split(/=(.*)/s) as [string, string?];
  const action = (REQUESTS as Partial<Record<string, ReachRequest["action"]>>)[option];
  if (action === undefined) return undefined;
  if (action === "print") return given === undefined ? { action } : `${option} takes no file`;
  const file = given ?? next();
  return file && !file.startsWith("-") ? { action, file } : `${option} requires a file, such as js2-reach.json`;
}

const linesOf = ({ name, version, reaches, unknown }: PackageReach): string[] => [
  `${name} ${version}${reaches.length + unknown.length === 0 ? ": nothing outside itself" : ""}`,
  ...reaches.map((reach) => `  ${reach}`),
  ...unknown.map(({ what, at, places }) => {
    const where = at === undefined ? "" : ` (${at}${places > 1 ? ` and ${places - 1} more` : ""})`;
    return `  unknown: ${what}${where}`;
  }),
];

/** The list as text. */
export const formatReach = (packages: readonly PackageReach[]): string =>
  packages.length === 0 ? "The build contains no npm package." : packages.flatMap(linesOf).join("\n");

const isPackageReach = (value: Partial<PackageReach> | null): boolean =>
  typeof value?.name === "string" &&
  typeof value.digest === "string" &&
  Array.isArray(value.reaches) &&
  Array.isArray(value.unknown);

function readAccepted(file: string): AcceptedReach {
  const accepted = JSON.parse(readFileSync(file, "utf-8")) as Partial<AcceptedReach> | null;
  const isList = Array.isArray(accepted?.packages) && accepted.packages.every(isPackageReach);
  if (accepted?.format !== 1 || !isList) throw new Error("not a list of --accept-reach");
  return accepted as AcceptedReach;
}

/** Why the build must stop, or undefined. */
function refusal(file: string, now: readonly PackageReach[], guardKeys: boolean): string | undefined {
  const accept = `To accept the list as it is now, run the same command with --accept-reach ${file}`;
  if (!existsSync(file)) return `${file} does not exist. ${accept}`;
  let accepted: AcceptedReach;
  try {
    accepted = readAccepted(file);
  } catch (error) {
    return `cannot read ${file}: ${(error as Error).message}. ${accept}`;
  }
  if (accepted.guardKeys !== guardKeys)
    return `${file} was made ${guardKeys ? "without --guard-keys, which this build uses" : "with --guard-keys, which this build does not use"}. ${accept}`;
  const grown = reachGrowth(accepted.packages, now);
  if (grown.length === 0) return undefined;
  const lines = grown.flatMap(({ name, version, added }) => [
    `  ${name} ${version}`,
    ...added.map((each) => `    ${each}`),
  ]);
  return `npm packages reach more than ${file} accepts:\n${lines.join("\n")}\n${accept}`;
}

/** Does what is asked: the text to print, or why the build must stop. */
export function runReach(
  { action, file }: ReachRequest,
  packages: readonly PackageReach[],
  { guardKeys = false }: CompileOptions,
): { readonly text?: string; readonly refusal?: string } {
  if (action === "check") return { refusal: refusal(file!, packages, guardKeys) };
  if (action === "accept") {
    const accepted: AcceptedReach = { format: 1, guardKeys, packages };
    writeFileSync(file!, `${JSON.stringify(accepted, null, 2)}\n`);
    return {
      text: `${formatReach(packages)}\n\nWrote ${file}. Keep it with the source, and build with --check-reach ${file}`,
    };
  }
  return { text: formatReach(packages) };
}
