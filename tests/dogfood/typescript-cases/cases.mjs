// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10211) The test cases of a TypeScript release, `tests/cases/{compiler,conformance}`, with their variations. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

/** What of the harness's result is compared, and the file it is in. */
const BASELINES = { errors: ".errors.txt", js: ".js", types: ".types", symbols: ".symbols" };

/** The options a case may list several values for, each a run of its own (`src/testRunner/compilerRunner.ts`). */
const VARYING = [
  "affectsProgramStructure",
  "affectsEmit",
  "affectsModuleResolution",
  "affectsBindDiagnostics",
  "affectsSemanticDiagnostics",
  "affectsSourceFile",
  "affectsDeclarationPath",
  "affectsBuildInfo",
];

function decoded(path) {
  const bytes = readFileSync(path);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le").slice(1);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return bytes.swap16().toString("utf16le").slice(1);
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}

/** The values that `list` ("a, b", "*, -c") names for an option with `values`; none when it names only one. */
function listedValues(list, values) {
  const entries = (list ?? "").split(",").map((entry) => entry.trim().toLowerCase());
  const excluded = entries.filter((entry) => /^[-!]/.test(entry)).map((entry) => entry.slice(1));
  const included = entries.filter((entry) => entry && entry !== "*" && !/^[-!]/.test(entry));
  const all = entries.includes("*");
  if (included.length <= 1 && !all && excluded.length === 0) return [];
  const chosen = new Map();
  const isNew = (key) =>
    !chosen.has(key) && (values?.get(key) === undefined || ![...chosen.values()].includes(values.get(key)));
  for (const key of [...included, ...(all ? (values?.keys() ?? []) : [])])
    if (isNew(key)) chosen.set(key, values?.get(key));
  for (const key of excluded)
    for (const [other, value] of chosen)
      if (other === key || (value !== undefined && value === values?.get(key))) chosen.delete(other);
  return [...chosen.keys()];
}

/** The cases of the checkout at `root`, read with the options that the release `ts` knows. */
export function typescriptCases(ts, root) {
  const options = new Map(ts.optionDeclarations.map((option) => [option.name.toLowerCase(), option]));
  const varying = ts.optionDeclarations
    .filter((option) => !option.isCommandLineOnly && (option.type === "boolean" || typeof option.type === "object"))
    .filter((option) => VARYING.some((flag) => option[flag]))
    .map(({ name }) => name)
    .concat("noEmit", "isolatedModules");
  const valuesOf = (name) => {
    const type = options.get(name.toLowerCase())?.type;
    return type === "boolean"
      ? new Map([
          ["true", 1],
          ["false", 0],
        ])
      : typeof type === "object"
        ? type
        : undefined;
  };
  return {
    files: ["compiler", "conformance"].flatMap((directory) =>
      readdirSync(join(root, "tests/cases", directory), { recursive: true })
        .filter((file) => /\.tsx?$/.test(file))
        .sort()
        .map((file) => `tests/cases/${directory}/${file.replaceAll("\\", "/")}`),
    ),
    /** The text of `file` and the options of each of its runs. The harness has no symbolic links. */
    read(file) {
      const text = decoded(join(root, file));
      if (/^\/{2}\s*@(link|symlink)\s*:/im.test(text)) return { text, runs: [] };
      const settings = new Map(
        [...text.matchAll(/^\/{2}\s*@(\w+)\s*:\s*([^\r\n]*)/gm)].map(([, name, value]) => [name, value.trim()]),
      );
      let runs = [{}];
      for (const name of new Set(varying)) {
        const values = listedValues(settings.get(name), valuesOf(name));
        if (values.length > 0) runs = runs.flatMap((run) => values.map((value) => ({ ...run, [name]: value })));
      }
      return { text, runs };
    },
    /** The release's own results of a run, by part; "" where it has none. */
    baselines(file, run) {
      const names = Object.keys(run).sort();
      const variation = names.map((name) => `${name.toLowerCase()}=${run[name].toLowerCase()}`).join(",");
      const stem = basename(file, extname(file)) + (names.length > 0 ? `(${variation})` : "");
      const text = (ending) => {
        const path = join(root, "tests/baselines/reference", stem + ending);
        return existsSync(path) ? decoded(path) : "";
      };
      return Object.fromEntries(Object.entries(BASELINES).map(([part, ending]) => [part, text(ending)]));
    },
  };
}

/** The declaration files that cases read, by their name in the harness: the package's and the checkout's `tests/lib`. */
export function sharedFiles(entry, root) {
  const files = (directory, prefix, wanted) =>
    readdirSync(directory, { recursive: true })
      .filter((file) => wanted.test(file))
      .map((file) => [`${prefix}/${file.replaceAll("\\", "/")}`, decoded(join(directory, file))]);
  return [
    ...files(dirname(entry), "/.ts", /^(lib\.(.*\.)?d\.ts|typescript.*\.d\.ts)$/),
    ...files(join(root, "tests/lib"), "/.lib", /\.ts$/),
  ];
}
