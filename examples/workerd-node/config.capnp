using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .worker) ],
  sockets = .sockets,
);

const sockets :List(Workerd.Socket) = [
  (name = "http", address = "127.0.0.1:8787", http = (), service = "main"),
];

const date :Text = "2026-12-01";

const worker :Workerd.Worker = (
  modules = .modules,
  compatibilityFlags = ["no_nodejs_compat"],
  compatibilityDate = .date,
);

const modules :List(Workerd.Worker.Module) = [
  (name = "worker.js", esModule = embed "worker.js"),
  (name = "headers.js", esModule = embed "headers.js"),
  (name = "socket.js", esModule = embed "socket.js"),
  (name = "command.wasm", wasm = embed "command.wasm"),
];
