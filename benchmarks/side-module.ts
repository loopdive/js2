// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10298) A host that compiles texts with js2 while the program runs, and links each as a side module. A program reaches
 * its host only as a web page does, so it hands the text over with `prompt`, and the answer comes back as a text.
 */
import { pageExchange } from "../src/runtime/page-line.js";
import { EMBEDDER_CLOCK } from "../src/shared/contracts/host-time.js";
import { EMBEDDER_PAGE, type PageReply, type PageRequest, WINDOW } from "../src/shared/contracts/page-abi.js";

/** The side module for a text: js2 knows it now, so it compiles the `eval` like any other code. */
export const sideModuleSource = (text: string): string =>
  `export function run(): number {\n  return eval(${JSON.stringify(text)});\n}\n`;

/** An instance of `module` whose texts run in the modules of `moduleFor`. Each text is linked once. */
export function startWithSideModules(
  module: WebAssembly.Module,
  moduleFor: (text: string) => WebAssembly.Module,
): WebAssembly.Instance {
  const linked = new Map<string, () => number>();
  const link = (text: string) => {
    const run = new WebAssembly.Instance(moduleFor(text), {}).exports.run as () => number;
    linked.set(text, run);
    return run;
  };
  const answer = ([operation, , member, text]: PageRequest): PageReply => {
    if (operation === "global") return { value: { o: WINDOW, m: member as string } };
    return { value: String((linked.get(text as string) ?? link(text as string))()), written: undefined };
  };
  return new WebAssembly.Instance(module, {
    [EMBEDDER_PAGE.module]: { [EMBEDDER_PAGE.name]: pageExchange(answer), [EMBEDDER_CLOCK.name]: Date.now },
  });
}
