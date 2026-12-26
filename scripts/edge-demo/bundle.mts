// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Joins a program of the page /demos/edge/ (#9604) and what it imports to one JavaScript module. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";

const RUNTIME = join(import.meta.dirname, "../node-lib/runtime");
const NAMESPACE = "node-lib";
const BUFFER = join(import.meta.dirname, "buffer.js");

/** Files of js2's own part of Node's library, by names such as `node-lib:lean/http`. They ask its loader for each other. */
const nodeLibrary: Plugin = {
  name: NAMESPACE,
  setup({ onLoad, onResolve }) {
    onResolve({ filter: /^node:http$/ }, () => ({ path: "lean/http", namespace: NAMESPACE }));
    onResolve({ filter: /^buffer$/ }, () => ({ path: BUFFER }));
    onResolve({ filter: /^node-lib:/ }, ({ path }) => ({
      path: path.slice(NAMESPACE.length + 1),
      namespace: NAMESPACE,
    }));
    // Only what the lean `http` does not use of the parser asks for libuv's clock.
    onLoad({ filter: /^bindings\/timers$/, namespace: NAMESPACE }, () => ({ contents: "" }));
    onLoad({ filter: /./, namespace: NAMESPACE }, ({ path }) => ({
      contents: readFileSync(join(RUNTIME, `${path}.js`), "utf8")
        .replace("const { library } = requireBuiltin;\n", "")
        .replace(/^absent\(.*\n/gm, "")
        .replace(/(?:(?:requireBuiltin\.)?library\.)?\binternalBinding\("(.+?)"\)/g, `require("node-lib:bindings/$1")`)
        .replace(`requireBuiltin("buffer")`, `require("buffer")`)
        .replace(/\brequireBuiltin\("(.+?)"\)/g, `require("node-lib:$1")`),
    }));
  },
};

/** `globals`: files whose exports the program finds without an import. */
export async function bundled(code: string, globals: readonly string[] = []): Promise<string> {
  const { outputFiles } = await build({
    stdin: { contents: code, resolveDir: import.meta.dirname },
    bundle: true,
    write: false,
    format: "esm",
    target: "es2022",
    inject: globals.map((file) => join(import.meta.dirname, file)),
    define: { "process.env.PORT": '"8080"' },
    plugins: [nodeLibrary],
  });
  return outputFiles[0]!.text;
}
