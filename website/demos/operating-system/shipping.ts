// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) A program as one HTML file: its optimized module, what may ask for what, and the small worker that runs it. */
import type { Files } from "./linker.js";
import type { Grants } from "./permissions.js";

export interface Shipment {
  readonly root: string;
  readonly bytes: Uint8Array;
  readonly paths: readonly string[];
  readonly isWindow: boolean;
  readonly files: Files;
  readonly grants: Grants;
  /** The text of `process-worker.ts` as it is built. */
  readonly worker: string;
}

/** Text for a script in HTML, where `</script>` would end it. */
const inScript = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Runs in the shipped file. It is written out, so it uses nothing from here. */
const PAGE = `
const screen = document.querySelector("pre");
const bytes = Uint8Array.from(atob(shipment.module), (letter) => letter.charCodeAt(0));
const module = await WebAssembly.compile(bytes);
const address = URL.createObjectURL(new Blob([shipment.worker], { type: "text/javascript" }));
// A file that is opened from a disk may start classic workers only.
const worker = new Worker(address);
const add = (text) => { screen.textContent += text; };
worker.onerror = ({ message }) => add(message ?? "The program did not start in this browser.");
worker.onmessage = ({ data }) => {
  if ("screen" in data) screen.textContent = data.screen;
  else if ("answer" in data) add(data.answer);
  else if ("printed" in data) add(data.printed + "\\n");
  else if ("error" in data) add("\\n" + data.error);
};
const { files, grants, paths, isWindow } = shipment;
worker.postMessage({ start: [{ module, paths }], files, grants, args: [], input: "", isWindow });
`;

export function shippedPage({ root, bytes, worker, ...rest }: Shipment): string {
  const shipment = { ...rest, worker, module: base64(bytes) };
  return `<!doctype html>
<html lang="en">
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light dark">
<title>${root}</title>
<style>body { margin: 24px; background: #060a14; color: #fff } pre { font: 14px/1.25 ui-monospace, Menlo, Consolas, monospace }</style>
<pre></pre>
<script type="module">
const shipment = ${inScript(shipment)};
${PAGE}</script>
</html>
`;
}
