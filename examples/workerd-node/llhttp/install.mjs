// Replace only the MessageParser binding for this compiler process.
import { readFileSync } from "node:fs";
import { RUNTIME } from "../../../src/node/library/generated/node-files.ts";

export function install(transport) {
  const key = "bindings/http/messages";
  if (!RUNTIME[key]) throw new Error("Missing Node HTTP binding");
  RUNTIME[key] = ["messages", transport]
    .map((file) => readFileSync(new URL("./" + file + ".js", import.meta.url), "utf8"))
    .join("\n");
}
