// `switch` with a fall-through, `throw`, `catch` and `finally`.
function classify(code) { //| func @classify(%0: i32 code) -> string {
                          //|   slot $text: externref
                          //|   slot $__switch_disc: f64
                          //|   slot $__catch_error: externref
                          //|   %1: f64 = unary f64.convert_i32_s %0
  let text = "";          //|   %2: string = string.const ""
                          //|   %3: externref = coerce.to_externref %2
                          //|   slot.write %3 $text
  try {                   //|   try
    switch (code) {       //|   body {
                          //|     switch %1 breakLabel=0 discSlot=$__switch_disc tests=[1, 2, null]
                          //|     bodies[0] {
      case 1:
      case 2:
        text = "low";     //|     } bodies[1] {
                          //|       %4: string = string.const "low"
                          //|       %5: externref = coerce.to_externref %4
                          //|       slot.write %5 $text
        break;            //|       br.label label=0 mode=break
      default:
        throw code;       //|     } bodies[2] {
                          //|       %6: externref = intrinsic js.number.box (%1)
                          //|       throw %6
                          //|     }
    }
  } catch (error) {
    text = "other";       //|   } catchClause payloadSlot=$__catch_error {
                          //|     %7: string = string.const "other"
                          //|     %8: externref = coerce.to_externref %7
                          //|     slot.write %8 $text
  } finally {
    text += "!";          //|   } finallyBody {
                          //|     %9: externref = slot.read $text
                          //|     %10: string = string.const "!"
                          //|     %11: string = intrinsic js.value.as_string (%9)
                          //|     %12: string = string.concat %11, %10 concatMode=immutable
                          //|     %13: externref = coerce.to_externref %12
                          //|     slot.write %13 $text
                          //|   }
  }
  return text;            //|   %14: externref = slot.read $text
                          //|   %15: string = intrinsic js.value.as_string (%14)
                          //|   return %15
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: i32 = const i32 2
                          //|   %1: string = call @classify (%0) effects={reads=[], writes=[], throws=true, creates=false, runsClosures=false}
                          //|   return
                          //| }
