var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
var got = "none";
try {
  (function () {
    return x + 1;
  })();
} catch (e) {
  got = e && e.name;
}
log(got);
const x = 1;
