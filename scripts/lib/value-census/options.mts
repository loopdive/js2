// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the command line of the census asks for (`scripts/value-census.mts`).
import { type DoorOptions, doorOf } from "./front-door.mts";

export const USAGE =
  "usage: pnpm run census:values -- <program>... [--why] [--run] [--most <n>] [--seconds <n>] [--times] [--spellings] [--json <file>] [--flags <flags of the command line>]";

/** The flags that the website compiles its bundles with. */
const SITE_FLAGS = ["--target", "wasi", "-O", "--ir", "--skip-semantic-diagnostics"];
const HELP = ["-h", "--help"];
const SWITCHES = ["--why", "--run", "--times", "--spellings"];
const VALUED = ["--most", "--seconds", "--json"];

export interface Options {
  readonly programs: readonly string[];
  readonly door: DoorOptions;
  readonly why: boolean;
  readonly spellings: boolean;
  readonly json: string | undefined;
}

/** Arguments that the command does not take: it ends with the status 2 for them. */
export class Misuse extends Error {}

/** The switches and the values that stand before `--flags`, and the programs among them. */
function given(own: readonly string[]): { programs: string[]; flags: Map<string, string> } {
  const programs: string[] = [];
  const flags = new Map<string, string>();
  for (let at = 0; at < own.length; at++) {
    const arg = own[at]!;
    const value = own[at + 1];
    if (!arg.startsWith("-")) programs.push(arg);
    else if (SWITCHES.includes(arg)) flags.set(arg, "");
    else if (VALUED.includes(arg) && value !== undefined && !value.startsWith("--")) flags.set(arg, own[++at]!);
    else throw new Misuse(`${arg}: not known, or without its value`);
  }
  return { programs, flags };
}

/** A count that only a run takes. */
function counted(flags: ReadonlyMap<string, string>, flag: string): number | undefined {
  if (!flags.has(flag)) return undefined;
  const count = Number(flags.get(flag));
  if (!flags.has("--run")) throw new Misuse(`${flag} is for --run`);
  if (!(Number.isInteger(count) && count > 0)) throw new Misuse(`${flag} takes a whole number above 0`);
  return count;
}

/** Undefined where the arguments ask what the command takes. */
export function optionsOf(args: readonly string[]): Options | undefined {
  const flagsAt = args.indexOf("--flags");
  const own = flagsAt < 0 ? args : args.slice(0, flagsAt);
  if (own.some((arg) => HELP.includes(arg))) return undefined;
  const { programs, flags } = given(own);
  const unknown = programs.find((program) => !doorOf(program));
  if (unknown !== undefined) throw new Misuse(`${unknown}: neither a file nor a program of the benchmarks`);
  if (new Set(programs).size < programs.length) throw new Misuse("a program is named twice");
  if (programs.length < (flags.has("--spellings") ? 2 : 1)) throw new Misuse("too few programs");
  if (flagsAt >= 0 && programs.some((program) => doorOf(program) === "harness"))
    throw new Misuse("--flags is for files: a program of the benchmarks is compiled as its harness does");
  const run = { most: counted(flags, "--most"), seconds: counted(flags, "--seconds") };
  return {
    programs,
    door: {
      flags: flagsAt < 0 ? SITE_FLAGS : args.slice(flagsAt + 1),
      run: flags.has("--run") ? run : undefined,
      times: flags.has("--times"),
    },
    why: flags.has("--why"),
    spellings: flags.has("--spellings"),
    json: flags.get("--json"),
  };
}
