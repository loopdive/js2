var __out = "";
function __s(x) {
  return typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
}
function __log(a, b, c) {
  __out += __s(a) + "|" + __s(b) + "|" + __s(c) + ";";
}
function Packet(id) {
  this.id = id;
}
Packet.prototype.get = function () {
  return this.id;
};
function Holder() {
  this.q = null;
}
/** @param {Packet} q */
Holder.prototype.put = function (q) {
  this.q = q;
};
Holder.prototype.use = function () {
  var p = this.q;
  return call(p);
};
function call(x) {
  return x.get();
}
function main() {
  var h = new Holder();
  h.put(new Packet(7));
  return h.use();
}

try {
  __log(main(), 0, 0);
} catch (e) {
  __log("threw", 0, 0);
}
var out = __out;
