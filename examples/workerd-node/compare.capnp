using Workerd = import "/workerd/workerd.capnp";
using Base = import "config.capnp";

const fresh :Workerd.Config = (
  sockets = Base.sockets,
  services = [ (name = "main", worker = (
    modules = Base.modules,
    bindings = [(name = "FRESH", json = "true")],
    compatibilityFlags = ["no_nodejs_compat"],
    compatibilityDate = Base.date,
  )) ],
);

# nodejs_compat is on by default for this date.
const native :Workerd.Config = (
  sockets = Base.sockets,
  services = [ (name = "main", worker = (
    modules = [
      (name = "native.js", esModule = embed "native.js"),
      (name = "server.js", esModule = embed "server.js"),
    ],
    compatibilityDate = Base.date,
  )) ],
);
