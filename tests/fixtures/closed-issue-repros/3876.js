var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var p = Array.prototype;
log(
  p.hasOwnProperty("map"),
  Object.getOwnPropertyDescriptor(p, "map").value === Array.prototype.map,
  p === Array.prototype,
);
