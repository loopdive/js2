var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
log(
  Array.prototype.hasOwnProperty("map"),
  Object.getOwnPropertyNames(Array.prototype).indexOf("map") >= 0,
  Object.getOwnPropertyNames(String.prototype).indexOf("trim") >= 0,
  Object.prototype.hasOwnProperty.call(Date.prototype, "getTime"),
);
