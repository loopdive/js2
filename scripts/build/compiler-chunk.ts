// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { transform } from "esbuild";
import type { Plugin } from "vite";

// #9375 — The loader can read the large compiler chunk as a one-byte string if even
// the comments and regular expressions fit. Restrict this to the compiler:
// escaping the generated locale tables would multiply their size.
export function compilerChunk(): Plugin {
  return {
    name: "js2-compiler-chunk",
    apply: "build",
    renderChunk: {
      order: "post",
      async handler(code, chunk) {
        if (!chunk.moduleIds.some((id) => id.endsWith("/src/compiler.ts"))) return;
        // esbuild's charset option alone leaves comments intact. Drop ordinary
        // comments, then restore line breaks for readable Node stack traces.
        const options = { target: "node20", charset: "ascii", legalComments: "inline" } as const;
        const compact = await transform(code, { ...options, minifyWhitespace: true });
        const formatted = await transform(compact.code, options);
        return { code: formatted.code, map: null };
      },
    },
  };
}
