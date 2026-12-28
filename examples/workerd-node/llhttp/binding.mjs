// Build-time preload for this CLI process only. The shipped library on disk stays intact.
import { readFileSync } from "node:fs";
import { RUNTIME } from "../../../src/node-library/generated/node-files.ts";

const key = "bindings/http/messages";
if (!RUNTIME[key]) throw new Error("Missing Node HTTP binding");
RUNTIME[key] = readFileSync(new URL("./messages.js", import.meta.url), "utf8");
