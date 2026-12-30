// Report readiness through the same control pipe as workerd, without a probe request.
import { once } from "node:events";
import { writeSync } from "node:fs";
import { server } from "./server.js";

if (!server.listening) await once(server, "listening");
writeSync(3, JSON.stringify({ port: server.address().port }) + "\n");
