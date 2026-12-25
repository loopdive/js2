// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFile } from "node:child_process";

const RUNNER = new URL("./web-program.mjs", import.meta.url).pathname;

/** (#9351) What `answer()` of the compiled program says once its `start()` is through (`web-program.mjs`). */
export function answerOf(source: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, JS2WASM_DEFAULT_PATH: undefined, JS2WASM_VALIDATE_PREPARED: "0" };
    const options = ["--max-old-space-size=4096", "--import", "tsx", RUNNER];
    const child = execFile(process.execPath, options, { env }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin!.end(source);
  });
}
