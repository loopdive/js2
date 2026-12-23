// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8712 — a program compiled by the bundled compiler in a process of its own (./bundled-compiler-run.mjs).
import { execFile, execFileSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runnerOptions } from "./prepared-options.js";
import { REPO_ROOT } from "./repo-paths.js";

const BUNDLE = "scripts/compiler-bundle.mjs";
const BUILD = ["run", "-s", "build:compiler-bundle"];

/** The compile of the Temporal library needs less than 1,024 MB of heap. Without a limit the process takes 900 MB more. */
const HEAP = "--max-old-space-size=1536";

/** What is wrong with the bundle, if anything. A deleted source file shows in the time of its directory. */
function bundleDefect(): string | undefined {
  const built = statSync(join(REPO_ROOT, BUNDLE), { throwIfNoEntry: false })?.mtimeMs;
  if (built === undefined) return "is missing";
  const sources = [
    "src",
    ...(readdirSync(join(REPO_ROOT, "src"), { recursive: true }) as string[]).map((path) => `src/${path}`),
  ];
  const newer = [...sources, "scripts/compiler-bundle-entry.ts"].find(
    (path) => statSync(join(REPO_ROOT, path)).mtimeMs > built,
  );
  return newer && `is older than ${newer}`;
}

/** Builds the bundle where it is missing or older than the compiler's source. CI builds it before the tests, a push does not. */
export function requireCurrentBundle(): void {
  const defect = bundleDefect();
  if (defect === undefined) return;
  try {
    execFileSync("pnpm", BUILD, { cwd: REPO_ROOT, stdio: "pipe" });
  } catch (error) {
    throw new Error(`${BUNDLE} ${defect}, and \`pnpm ${BUILD.join(" ")}\` failed`, { cause: error });
  }
}

export interface BundledRun {
  readonly errors: readonly string[];
  /** The functions whose body is the run-time abort. */
  readonly abortBodies: readonly string[];
  /** What the program printed. */
  readonly lines: readonly string[];
}

/** Compiles and runs `source` until `signal`. The self-checks of the compiler are on where they are on in this process. */
export function runBundled(source: string, signal: AbortSignal): Promise<BundledRun> {
  const script = fileURLToPath(new URL("./bundled-compiler-run.mjs", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [HEAP, script], { maxBuffer: 2 ** 26, signal }, (error, stdout) =>
      error ? reject(error) : resolve(JSON.parse(stdout) as BundledRun),
    );
    child.stdin!.end(JSON.stringify({ source, options: runnerOptions() }));
  });
}
