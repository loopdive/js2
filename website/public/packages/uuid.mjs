/*!
 * uuid 14.0.3, compiled to WebAssembly by js2 (https://js2wasm.loopdive.com).
 *
 * uuid 14.0.3
 *
 * The MIT License (MIT)
 *
 * Copyright (c) 2010-2020 Robert Kieffer and other contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
const file = new URL("./uuid.wasm", import.meta.url);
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

export const v4 = () => call("v4", [{ random: [...crypto.getRandomValues(new Uint8Array(16))] }]);
export const v7 = () => call("v7", [{ msecs: Date.now(), random: [...crypto.getRandomValues(new Uint8Array(16))] }]);
export const v5 = (...args) => call("v5", args);
export const validate = (...args) => call("validate", args);
export const version = (...args) => call("version", args);
