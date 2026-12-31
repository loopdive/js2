// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How esbuild finds the modules and the data of this folder, by the names that FormatJS has for them. */
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("./", import.meta.url));

/** A data file is a function that parses its text: a text takes far less code than the object it describes. */
const parsing = (json) => `export default () => JSON.parse(${JSON.stringify(json.trimEnd())});`;
/** The same for the packed text of `packText`. */
const unpacking = (packed) => `import {unpackText} from '#packages/ecma402-abstract/packed.js'
export default () => JSON.parse(unpackText(${JSON.stringify(packed.trimEnd())}));`;
const LOADERS = { ".json": parsing, ".packed": unpacking };

export const formatjsSources = {
  name: "formatjs",
  setup(build) {
    build.onResolve({ filter: /^#(packages|data)\/|^@formatjs\/bigdecimal$/ }, ({ path }) => {
      const file = ROOT + (path[0] === "@" ? "bigdecimal/index.js" : path.replace(/^#(packages\/)?/, ""));
      return { path: existsSync(file) ? file : file.replace(/\.js$/, ".ts") };
    });
    build.onLoad({ filter: /\.(json|packed)$/ }, ({ path }) => ({
      contents: LOADERS[extname(path)](readFileSync(path, "utf8")),
      resolveDir: ROOT,
    }));
  },
};
