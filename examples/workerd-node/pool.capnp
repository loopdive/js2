using Workerd = import "/workerd/workerd.capnp";
using Base = import "config.capnp";

const config :Workerd.Config = (
  sockets = Base.sockets,
  services = [ (name = "main", worker = (
    modules = [
      (name = "worker.js", esModule = embed "worker.js"),
      (name = "headers.js", esModule = embed "headers.js"),
      (name = "socket.js", esModule = embed "pool.js"),
      (name = "base.js", esModule = embed "socket.js"),
      (name = "command.wasm", wasm = embed "llhttp/joined.wasm"),
    ],
    compatibilityFlags = ["no_nodejs_compat"],
    compatibilityDate = Base.date,
  )) ],
);
