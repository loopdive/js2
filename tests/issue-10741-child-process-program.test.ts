// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10741, #10759: one program that starts itself in each way `child_process` has says the same in js2 and in Node. */
import { expect, it } from "vitest";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `import { execFile, execFileSync, fork, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
const [node, file, role] = process.argv;
const log = (...parts) => console.log(parts.map(String).join(" "));
const roles = {
  echo() {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (text) => process.stdout.write(text.toUpperCase()));
    process.stdin.on("end", () => { process.stderr.write("done"); process.exitCode = 3; });
  },
  talk() {
    process.on("message", (message) => process.send({ got: message, isConnected: process.connected }));
    process.on("disconnect", () => log("child heard disconnect"));
    process.send("ready");
  },
  leave() { process.send("last words"); process.exit(5); },
  tell() {
    // CoreFoundation adds this even to an empty environment on the macOS host.
    if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
    log(JSON.stringify(process.env), process.argv.slice(3).join("|"), typeof process.send);
  },
  fail() { throw new TypeError("oh"); },
  both() { process.stdout.write("o".repeat(600)); process.stderr.write("e".repeat(600)); },
  sleep() { setInterval(() => {}, 1000); console.log("sleeping"); },
};
const ends = (child) => new Promise((done) => child.on("close", (...how) => done(how.join())));
const run = promisify(execFile);

async function streams() {
  const echo = spawn(node, [file, "echo"], { env: {} });
  let [out, error] = ["", ""];
  echo.stdout.setEncoding("utf8").on("data", (part) => (out += part));
  echo.stderr.on("data", (part) => (error += part));
  echo.on("spawn", () => log("spawned", echo.pid > 0));
  log("room", echo.stdin.write("x".repeat(3e6)));
  echo.stdin.on("drain", () => echo.stdin.end(" end"));
  log("echo", await ends(echo), out.length, out.slice(-5), error);
}
async function messages() {
  const talk = fork(file, ["talk"], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
  talk.stdout.on("data", (bytes) => log(String(bytes).trim()));
  talk.on("message", (message) => {
    log("message", JSON.stringify(message));
    if (message === "ready") for (const one of [{ a: [1, null, "ü"] }, "text", 7]) talk.send(one);
    if (message.got === 7) talk.disconnect();
  });
  log("talk", await new Promise((done) => talk.on("exit", done)), talk.connected);
  talk.send("late", (error) => log(error.code));
  const leave = fork(file, ["leave"]);
  leave.on("message", log);
  log("leave", await ends(leave));
}
async function outcomes() {
  log((await run(node, [file, "tell", "x y", ""], { env: { B: "ä", C: "" } })).stdout.trim());
  await run(node, [file, "fail"]).catch(({ code, stderr }) => log(code, stderr.includes("oh")));
  await run(node, [file, "sleep"], { timeout: 1500 }).catch(({ code, killed, signal }) => log(code, killed, signal));
  const sleep = spawn(node, [file, "sleep"], { stdio: ["ignore", "pipe", "ignore"] });
  sleep.stdout.once("data", () => log("kill", sleep.kill("SIGKILL"), sleep.killed));
  log("sleep", await ends(sleep), sleep.kill(), sleep.stdin);
  const three = await Promise.all([1, 2, 3].map((n) => run(node, [file, "tell", String(n)], { env: {} })));
  log(three.map(({ stdout }) => stdout.trim()).join(";"));
  const none = spawn("/no/such/program");
  none.on("error", ({ code, syscall }) => log(code, syscall, none.pid));
  log("sync", spawnSync("/no/such/program").error.code);
}
function synchronous() {
  const show = (args, options) => {
    const { status, signal, error, stdout, stderr } = spawnSync(node, [file, ...args], options);
    log(status, signal, error?.code, stdout?.length, stderr);
  };
  show(["echo"], { input: "x".repeat(3e6), maxBuffer: 1e7 });
  show(["echo"]);
  show(["sleep"], { timeout: 1500, killSignal: "SIGKILL" });
  show(["echo"], { input: "x".repeat(1e5), maxBuffer: 1000, stdio: ["pipe", "pipe", "ignore"] });
  show(["tell"], { input: "x".repeat(3e6), env: {} });
  log(spawnSync(node, [file, "both"], { maxBuffer: 1000 }).error.code);
  show(["tell"], { stdio: "inherit", env: {} });
  log(execFileSync(node, [file, "tell", "x"], { encoding: "utf8", env: { A: "1" } }).trim());
}
if (role) roles[role]();
else {
  synchronous();
  await streams();
  await messages();
  await outcomes();
}
`;

it("#10741 starts itself beside itself as in Node", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM, { startsItself: true });
  expect(node.lines.length).toBeGreaterThan(20);
  expect(wasi.lines).toEqual(node.lines);
});
