// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7172) Writes the realm libraries that the compiler ships as JavaScript texts, `src/stdlib/generated/`: the modules of
// `src/stdlib/console` and `src/stdlib/timers` without types, imports, exports and comments. `--check` only says whether the files are current.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import ts from "typescript";

const STDLIB = fileURLToPath(new URL("../src/stdlib/", import.meta.url));

/** The JavaScript of one module, its top-level names now names of the joined library. */
function linkedModule(name) {
  const compilerOptions = { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true };
  return ts
    .transpileModule(readFileSync(join(STDLIB, `${name}.ts`), "utf8"), { compilerOptions })
    .outputText.replace(/^import [^;]*;\n/gm, "")
    .replace(/^export \{\};\n/gm, "")
    .replace(/^export /gm, "");
}

/** Each library: its modules by the constant that holds their text, a module after those it uses while it starts. */
const LIBRARIES = {
  console: {
    CONSOLE_INSPECTION: [
      ...["text", "layout", "built-ins", "class-name", "printer", "primitive", "function-text", "inspect"],
      ...["error-kind", "opaque-kinds"],
    ],
    CONSOLE_COLLECTIONS: ["collection-kinds"],
    CONSOLE_DATES: ["date-kind"],
    CONSOLE_REGEXPS: ["regexp-kind"],
    CONSOLE_BINARIES: ["binary-kinds"],
    CONSOLE_WRAPPERS: ["wrapper-kinds"],
    CONSOLE_OUTPUT: ["format", "index"],
  },
  timers: { TIMERS: ["index"] },
};

async function generatedFile(library, parts) {
  const constants = Object.entries(parts).map(
    ([name, modules]) =>
      `export const ${name} = ${JSON.stringify(modules.map((module) => linkedModule(`${library}/${module}`)).join(""))};\n`,
  );
  const text = `// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Generated from src/stdlib/${library} by scripts/build-realm-libraries.mjs. Do not edit.
${constants.join("")}`;
  const path = join(STDLIB, "generated", `${library}-library.ts`);
  return { path, text: await format(text, { ...(await resolveConfig(path)), filepath: path }) };
}

const files = await Promise.all(Object.entries(LIBRARIES).map((entry) => generatedFile(...entry)));
const read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};
const stale = files.filter(({ path, text }) => read(path) !== text);
if (process.argv.includes("--check")) {
  for (const { path } of stale) console.error(`${path} is not current: run node scripts/build-realm-libraries.mjs`);
  if (stale.length > 0) process.exitCode = 1;
} else {
  mkdirSync(join(STDLIB, "generated"), { recursive: true });
  for (const { path, text } of stale) writeFileSync(path, text);
}
