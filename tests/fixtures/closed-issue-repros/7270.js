var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
(function () {
  "use strict";
  function put(obj, name, v) {
    obj[name] = v;
  }
  put({}, Symbol(), null);
  var a = [1, 2, 3];
  put(a, 0, 9);
  var f = function () {};
  put(f, "q", 1);
  log(a[0], f.q);
})();
