// #9357: files with a memory of their own keep it in a native program.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { RUNTIME_C } from "../src/native/runtime-c.js";
import { isolate, start } from "./isolate-helpers.js";

/** Sends one string to the first export of the entry and prints the string that comes back. */
const HOST_C = String.raw`
#include <stdio.h>
void js2_hostBegin(void); void js2_hostPut(double); void js2_hostEnd(void); double js2_hostTake(void); void js2_export0(void);
int main(int argc, char **argv) {
  js2_prepare(argc, argv);
  const char *text = argv[1];
  double head[] = {4, -1, 7, -1, 1, -1, 5, (double)strlen(text)};
  js2_hostBegin();
  for (int i = 0; i < 8; i++) js2_hostPut(head[i]);
  for (; *text; text++) js2_hostPut(*text);
  js2_hostEnd();
  js2_export0();
  for (int parts = (int)js2_hostTake(); parts > 0; parts--) {
    int size = (int)js2_hostTake();
    if (size < 0) js2_hostTake();
    else while (size--) putchar((int)js2_hostTake());
  }
  return 0;
}`;

it("#9357: isolated files run natively, each with its own memory", { timeout: 120_000 }, async () => {
  const program = await isolate({
    "app.js": `import { shout } from "./shout.js"; export function greet(name) { return "Hello " + shout(name); }`,
    "shout.js": `let calls = 0; export function shout(text) { calls += 1; return text.toUpperCase() + "!".repeat(calls); }`,
  });
  expect(await (await start(program))("ada")).toBe("Hello ADA!");
  const text = moduleToLlvm(program.binary, {
    names: ["hostBegin", "hostPut", "hostEnd", "hostTake", "export0"],
  });
  expect(text.match(/^@memory\d+ = /gm)!.length).toBeGreaterThan(1);
  const folder = mkdtempSync(join(tmpdir(), "js2-native-test-"));
  try {
    const [module, host, output] = ["module.ll", "host.c", "program"].map((name) => join(folder, name)) as [
      string,
      string,
      string,
    ];
    writeFileSync(module, text);
    writeFileSync(host, RUNTIME_C + HOST_C);
    const built = spawnSync("clang", ["-O1", "-w", module, host, "-o", output, "-lm"], { encoding: "utf8" });
    expect(built.stderr).toBe("");
    const { stdout, stderr } = spawnSync(output, ["ada"], { encoding: "utf8" });
    expect(stderr).toBe("");
    expect(stdout).toBe("Hello ADA!");
  } finally {
    rmSync(folder, { recursive: true });
  }
});
