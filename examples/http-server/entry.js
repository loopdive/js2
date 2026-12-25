// What the host calls. `gateway.js` is `gateway.cjs` with Node's modules, which `build.mts` makes.
export { advance } from "./clock.js";
import "./gateway.js";

const gateway = globalThis.httpGateway;
export function open(id) {
  gateway.open(id);
}
export function write(id, bytes) {
  gateway.write(id, bytes);
}
export function end(id) {
  gateway.end(id);
}
export function read(id) {
  return gateway.read(id);
}
export function isClosed(id) {
  return gateway.isClosed(id);
}
export function forget(id) {
  gateway.forget(id);
}
