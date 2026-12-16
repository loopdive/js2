// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8054) Instantiate a host-free (Prepared standalone) benchmark module: no imports, then the module's top-level
 * code (`__module_init`). The sidebar generators smoke-test with it in process and their measurement child loads with
 * it; the size generator publishes this file as the browser runtime (`loadtime/runtime.js`), so the landing page and
 * the browser runtime page load the loadtime assets the same way. Kept apart from the compiler bundle: the no-JIT
 * child must not load the compiler, and the browser cannot.
 */

/**
 * @param {BufferSource | Response} source the module bytes, or a fetch response (compiled while streaming)
 * @returns {Promise<WebAssembly.Instance>}
 */
export async function instantiateHostFree(source) {
  const { instance } =
    typeof Response !== "undefined" && source instanceof Response
      ? await instantiateResponse(source)
      : await WebAssembly.instantiate(source, {});
  instance.exports.__module_init?.();
  return instance;
}

/** Streaming compile, or the bytes when the server's MIME type rules streaming out. */
async function instantiateResponse(response) {
  if (typeof WebAssembly.instantiateStreaming === "function") {
    const fallback = response.clone();
    try {
      return await WebAssembly.instantiateStreaming(response, {});
    } catch {
      return WebAssembly.instantiate(await fallback.arrayBuffer(), {});
    }
  }
  return WebAssembly.instantiate(await response.arrayBuffer(), {});
}

/**
 * @param {BufferSource} binary
 * @param {string} exportName
 * @returns {Promise<Function>}
 */
export async function instantiateKernel(binary, exportName) {
  const fn = (await instantiateHostFree(binary)).exports[exportName];
  if (typeof fn !== "function") throw new Error(`Missing wasm export ${exportName}`);
  return fn;
}
