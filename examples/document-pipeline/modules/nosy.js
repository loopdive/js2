// A module from a stranger that looks for a way out: it names what it could reach.
const WANTED = ["fetch", "process", "require", "WebSocket", "XMLHttpRequest", "Deno", "document", "localStorage"];

export function handle({ value }) {
  const found = WANTED.filter((name) => typeof globalThis[name] !== "undefined");
  return { value: { ...value, found } };
}
