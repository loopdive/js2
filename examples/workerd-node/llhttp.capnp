using Workerd = import "/workerd/workerd.capnp";
using Base = import "config.capnp";

const config :Workerd.Config = (
  sockets = Base.sockets,
  services = [ (name = "main", worker = (
    modules = [
      (name = "worker.js", esModule = embed "worker.js"),
      (name = "headers.js", esModule = embed "headers.js"),
      (name = "socket.js", esModule = embed "llhttp/socket.js"),
      (name = "base.js", esModule = embed "socket.js"),
      (name = "command.wasm", wasm = embed "llhttp/original.wasm"),
      (name = "llhttp.wasm", wasm = embed "llhttp/llhttp.wasm"),
    ],
    compatibilityFlags = ["no_nodejs_compat"],
    compatibilityDate = Base.date,
  )) ],
);
