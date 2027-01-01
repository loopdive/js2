// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { virtualFilename } from "../../shared/contracts/virtual-filename.js";

export interface GuestPackageMap {
  readonly filename: string;
  readonly source: string;
}

/** The option environment participates in lookup but never becomes process.execArgv. */
export interface EvalCommand {
  readonly cwd: string;
  readonly execArgv: readonly string[];
  readonly nodeOptions?: string;
  readonly packageMap?: GuestPackageMap;
}

export function mapKey(map: GuestPackageMap) {
  if (
    typeof map?.filename !== "string" ||
    virtualFilename(map.filename.slice(1)) !== map.filename ||
    typeof map.source !== "string"
  )
    return undefined;
  return JSON.stringify([map.filename, map.source]);
}

/** NODE_OPTIONS separates words at spaces outside double quotes. Backslashes escape only inside quotes. */
function optionWords(text: string) {
  if (typeof text !== "string" || text.includes("\0")) throw TypeError("Invalid NODE_OPTIONS");
  const words: string[] = [];
  let quoted = false;
  let word = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (quoted && ch === "\\") {
      if (++i === text.length) throw Error("Trailing escape in NODE_OPTIONS");
      word += text[i];
    } else if (!quoted && ch === " ") {
      if (word) words.push(word);
      word = "";
    } else word += ch;
  }
  if (quoted) throw Error("Unterminated string in NODE_OPTIONS");
  if (word) words.push(word);
  return words;
}

/** Only eval accepts input grammar options. CLI switches take precedence over the environment. */
export function loaderFlags(flags: readonly string[], preserveSymlinks = false, evaluation = false) {
  let mapName: string | undefined;
  let inputType: "commonjs" | "module" | "commonjs-typescript" | "module-typescript" | undefined;
  let detectModule: boolean | undefined;
  let stripTypes: boolean | undefined;
  let preserveSymlinksMain = false;
  const map = "--experimental-package-map";
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!;
    if (evaluation && (flag === "--experimental-detect-module" || flag === "--no-experimental-detect-module")) {
      detectModule = flag === "--experimental-detect-module";
      continue;
    }
    if (
      evaluation &&
      (flag === "--strip-types" ||
        flag === "--experimental-strip-types" ||
        flag === "--no-strip-types" ||
        flag === "--no-experimental-strip-types")
    ) {
      stripTypes = !flag.startsWith("--no-");
      continue;
    }
    if (evaluation && (flag === "--input-type" || flag.startsWith("--input-type="))) {
      const mode = flag === "--input-type" ? flags[++i] : flag.slice("--input-type=".length);
      if (mode !== "module" && mode !== "commonjs" && mode !== "module-typescript" && mode !== "commonjs-typescript")
        throw Error("Unsupported Node input type: " + mode);
      inputType = mode;
      continue;
    }
    // The pinned Node release enables synchronous require(esm) by default.
    if (flag === "--experimental-require-module" || (evaluation && flag === "--no-warnings")) continue;
    if (flag === "--preserve-symlinks" || flag === "--no-preserve-symlinks") {
      preserveSymlinks = flag === "--preserve-symlinks";
      continue;
    }
    if (flag === "--preserve-symlinks-main" || flag === "--no-preserve-symlinks-main") {
      preserveSymlinksMain = flag === "--preserve-symlinks-main";
      continue;
    }
    const value = flag === map ? flags[++i] : flag.startsWith(map + "=") ? flag.slice(map.length + 1) : undefined;
    if (!value || mapName) throw Error(`Unsupported Node command option: ${flag}`);
    mapName = value;
  }
  return { mapName, preserveSymlinks, preserveSymlinksMain, inputType, detectModule, stripTypes };
}

/** A rejected Node entry reports its diagnostic before any dependency or user statement runs. */
export function rejectedEntry(message: string) {
  return `process.stderr.write(${JSON.stringify(message + "\n")});\nprocess.exitCode = 1;\n`;
}

/** Parse the two sources separately so an incomplete environment flag cannot consume a CLI argument. */
export function evalFlags(args: readonly string[], nodeOptions = "") {
  const words = optionWords(nodeOptions);
  const env = loaderFlags(words, false, true);
  const cli = loaderFlags(args.slice(0, -2), env.preserveSymlinks, true);
  return {
    ...cli,
    inputType: cli.inputType ?? env.inputType,
    detectModule: cli.detectModule ?? env.detectModule ?? true,
    stripTypes: cli.stripTypes ?? env.stripTypes ?? true,
    mapName: cli.mapName ?? env.mapName,
    noWarnings: words.includes("--no-warnings"),
  };
}
