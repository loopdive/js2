// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9937) What runs in the window of the app: the finished module of the notebook, without a compiler. */
import { graphicsDevice } from "../../website/playground/browser-device.js";
import { outputByCell } from "../../website/demos/notebook/notebook.js";
import { runProgram } from "../../website/demos/notebook/program-host.js";
// `build.mts` puts the bytes here.
import onDevice from "notebook:webgpu";
import onProcessor from "notebook:cpu";

/** The app's side of `print`, which only the app's own window has. */
const { webkit } = window as unknown as {
  readonly webkit?: { readonly messageHandlers: { readonly print: { postMessage(line: string): void } } };
};
const print = (line: string): void => (webkit ? webkit.messageHandlers.print.postMessage(line) : console.log(line));

const status = document.getElementById("status")!;
const device = await graphicsDevice();
const place = device ? "the graphics processor" : "the processor";
status.textContent = `Training on ${place} …`;
const start = performance.now();
try {
  await runProgram(device ? onDevice : onProcessor, {
    page: document.getElementById("page")!,
    device,
    signal: new AbortController().signal,
    print: outputByCell((_, line) => print(line)),
  });
  status.textContent = `Trained in ${((performance.now() - start) / 1000).toFixed(1)} s on ${place}.`;
} catch (error) {
  status.textContent = String(error);
}
print(status.textContent);
