// Compiles the scene's Python in the browser, with js2 itself.
import { compilePython } from "../../../src/compiler/python-program.ts";
import { withReader } from "./reader.js";

function compiled(text) {
  const { source, kept, error } = withReader(text);
  if (error) return { error };
  const started = performance.now();
  try {
    const module = compilePython(source, { backend: "wasmgc" });
    return { module, kept, time: performance.now() - started };
  } catch (thrown) {
    // Only the errors of a program have a place.
    const { detail = String(thrown), position } = thrown;
    if (!position || position.line <= text.split("\n").length)
      return { error: { message: detail, line: position?.line } };
    return {
      error: {
        message: `The page cannot read the scene: ${detail}. Each thing needs x, y, z, size, red, green and blue; each label x, y, z and text.`,
      },
    };
  }
}

addEventListener("message", ({ data: { id, question } }) => postMessage({ id, answer: compiled(question) }));
