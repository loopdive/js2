/*!
 * semver 7.8.6, compiled to WebAssembly by js2 (https://js2wasm.loopdive.com).
 *
 * semver 7.8.6
 *
 * The ISC License
 *
 * Copyright (c) Isaac Z. Schlueter and Contributors
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
 * IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
const file = new URL("./semver.wasm", import.meta.url);
const module = await compileFile();
let wasm = (await WebAssembly.instantiate(module)).exports;

async function compileFile() {
  if (file.protocol === "file:") return WebAssembly.compile(await (await import("node:fs/promises")).readFile(file));
  const response = await fetch(file);
  // A browser keeps the machine code for the next visit only when it compiles the response itself.
  return response.headers.get("content-type") === "application/wasm"
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer());
}

/** Calls a function of the module. Arguments and result are plain data and cross as JSON. */
function call(name, args) {
  const request = JSON.stringify([name, args]);
  let response = "";
  try {
    for (let i = 0; i < request.length; i++) wasm.write(request.charCodeAt(i));
    const length = wasm.call();
    for (let i = 0; i < length; i++) response += String.fromCharCode(wasm.read(i));
  } catch (error) {
    // A trap, such as a full stack, can leave the instance half-way through a call.
    wasm = new WebAssembly.Instance(module).exports;
    throw error;
  }
  const { value, error } = JSON.parse(response);
  if (error) throw Object.assign(new Error(error.message), { name: error.name ?? "Error" });
  return value;
}

export const satisfies = (...args) => call("satisfies", args);
export const maxSatisfying = (...args) => call("maxSatisfying", args);
export const inc = (...args) => call("inc", args);
export const sort = (...args) => call("sort", args);
