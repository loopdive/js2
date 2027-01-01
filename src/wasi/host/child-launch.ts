// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How a command starts itself anew in a process of its own (#10445, #10741). */
import { serveChildren } from "./child-broker.js";
import { pollWithStreams } from "./child-poll.js";
import { childStreams, type ChildStreams } from "./child-streams.js";
import { childPackets } from "./command-mailbox.js";
import { endpoint, type ChildCommand, type CommandPort, commandPort } from "./command-port.js";
import { overVectors } from "./guest-vectors.js";
import type { CommandSurroundings } from "./wasi-command.js";

/** What some bundlers call to keep the names of functions, whose texts are the code below. */
const NAMED = "const __name = value => value;";

/** The code of the thread that has the children of a command. */
const BROKER = `${NAMED}
const { port, news } = require("node:worker_threads").workerData;
(${serveChildren})(port, news, require);`;

/** What lets `command`, whose bytes are `image`, start itself. `runCode` runs a `program` as `command` with `port`. */
export const selfPort = (
  image: Uint8Array,
  command: CommandSurroundings,
  runCode: string,
  load: (name: string) => unknown,
): CommandPort =>
  commandPort(
    image,
    command,
    {
      bootstrap: childCode(runCode),
      tcpBootstrap: command.allowChildTCP ? tcpChildCode(runCode) : undefined,
      streams: childStreams(BROKER, load, { makePoll: pollWithStreams, makeMove: overVectors }),
    },
    load,
  );

/** For a child: the streams that it has from its parent, if any. */
function givenPort({ given = [] }: ChildCommand, makeStreams: () => ChildStreams): CommandPort | undefined {
  if (given.length === 0) return undefined;
  const { adopt, extend, end } = makeStreams();
  given.forEach(adopt);
  return { variables: {}, extend, end };
}

/** For a child: ends it with the process at the other end of `lifeline`, however that one ends and whatever this one does. */
function endWithParent(lifeline: number, load: (name: string) => unknown): void {
  const { Worker } = load("node:worker_threads") as typeof import("node:worker_threads");
  const code = `const lifeline = new (require("node:net").Socket)({ fd: ${lifeline} });
lifeline.on("error", () => {}).on("close", () => process.kill(process.pid, "SIGKILL")).resume();`;
  new Worker(code, { eval: true, execArgv: [] }).unref();
}

const IMAGE = `const input = require("node:fs").readFileSync(at);
const split = input.indexOf(10);
const command = JSON.parse(input.subarray(0, split).toString());
const program = new WebAssembly.Module(input.subarray(split + 1));`;

/** Loopback peers share a framed socket, separate from the streams of ordinary children. */
const tcpChildCode = (runCode: string): string => `${NAMED}
const at = 3;
${IMAGE}
const port = {
  variables: { JS2_WASI_TCP_FD: "2147483646", JS2_WASI_IPC_FD: "2147483646" },
  extend(calls, memory) {
    const move = (${endpoint})((${childPackets})(require), memory, ${overVectors});
    for (const [name, transfer] of Object.entries(move)) {
      const host = calls[name];
      calls[name] = (fd, ...operands) => (fd === 2147483646 ? transfer : host)(fd, ...operands);
    }
  },
  end() {},
};
${runCode}`;

/** Its header and program travel as data on the stream whose number is the argument. */
const childCode = (runCode: string): string => `${NAMED}
const at = Number(process.argv[1]);
(${endWithParent})(at + 1, require);
${IMAGE}
const makeStreams = () => (${childStreams})(${JSON.stringify(BROKER)}, require, {
  makePoll: ${pollWithStreams},
  makeMove: ${overVectors},
});
const port = (${givenPort})(command, makeStreams);
${runCode}`;
