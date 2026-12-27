using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .worker) ],
  sockets = [ (name = "http", address = "127.0.0.1:8787", http = (), service = "main") ],
);

const worker :Workerd.Worker = (
  modules = [
    (name = "worker.js", esModule = embed "worker.js"),
    (name = "socket.js", esModule = embed "socket.js"),
    (name = "server.wasm", wasm = embed "server.wasm"),
  ],
  compatibilityDate = "2026-12-01",
);
