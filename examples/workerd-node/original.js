// Request Node's Server class, which selects Node's own HTTP library in js2.
import { Server } from "node:http";
import { server } from "./server.js";
import { serve as next } from "./command.js";

if (!(server instanceof Server)) throw new Error("Expected an http.Server");

export function serve() {
  next();
}
