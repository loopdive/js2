// Answers the text of an HTTP request with a server that listens: every text comes on a connection of its own.
import "../../examples/http-server/server.cjs";
import { listening } from "node-lib:lean/http";
import { utf8 } from "node-lib:lean/http/bytes";
import { enter } from "node-lib:lean/http/jobs";

let connection;

/** What the server has sent since the last call. */
export const take = () => Buffer.from(connection.take(), "latin1").toString().replaceAll("\r\n", "\n");

export function answer(text) {
  enter(() => {
    connection?.destroy();
    connection = listening[0].accept("127.0.0.1", 1);
    const [head, ...body] = text.split("\n\n");
    connection.receive(`${head.trimEnd().replaceAll("\n", "\r\n")}\r\n\r\n${utf8(body.join("\n\n"))}`);
  });
  return take();
}
