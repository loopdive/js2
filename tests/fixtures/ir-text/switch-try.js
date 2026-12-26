// `switch` with a fall-through, `throw`, `catch` and `finally`.
function classify(code) { //| func @classify(%0: externref code) -> externref {
                          //|   slot $text: externref
                          //|   slot $__switch_number_value: externref
                          //|   slot $__switch_number_key: i32
                          //|   slot $__switch_disc: i32
                          //|   slot $__catch_error: externref
  let text = "";          //|   %1: string = string.const ""
                          //|   %2: externref = coerce.to_externref %1
                          //|   slot.write %2 $text
  try {                   //|   try
    switch (code) {       //|   body {
                          //|     slot.write %0 $__switch_number_value
                          //|     %3: i32 = const i32 0
                          //|     %4: externref = slot.read $__switch_number_value
                          //|     %5: bool = intrinsic js.value.is_number (%4)
                          //|     %6: i32 = if %5
                          //|     then {
                          //|       %7: externref = slot.read $__switch_number_value
                          //|       %8: f64 = intrinsic js.number.unbox (%7)
                          //|       %9: i32 = unary i32.trunc_sat_f64_s %8
                          //|       %10: f64 = unary f64.convert_i32_s %9
                          //|       %11: i32 = binary f64.eq %8, %10
                          //|       %12: i32 = select %11, %9, %3
                          //|     } else {
                          //|     } thenValue=%12 elseValue=%3
                          //|     switch %6 breakLabel=0 discSlot=$__switch_disc tests=[1, 2, null]
                          //|     bodies[0] {
      case 1:
      case 2:
        text = "low";     //|     } bodies[1] {
                          //|       %13: string = string.const "low"
                          //|       %14: externref = coerce.to_externref %13
                          //|       slot.write %14 $text
        break;            //|       br.label label=0 mode=break
      default:
        throw code;       //|     } bodies[2] {
                          //|       %15: externref = coerce.to_externref %0
                          //|       throw %15
                          //|     }
    }
  } catch (error) {
    text = "other";       //|   } catchClause payloadSlot=$__catch_error {
                          //|     %16: string = string.const "other"
                          //|     %17: externref = coerce.to_externref %16
                          //|     slot.write %17 $text
  } finally {
    text += "!";          //|   } finallyBody {
                          //|     %18: externref = slot.read $text
                          //|     %19: string = string.const "!"
                          //|     %20: string = intrinsic js.value.as_string (%18)
                          //|     %21: string = string.concat %20, %19 concatMode=immutable
                          //|     %22: externref = coerce.to_externref %21
                          //|     slot.write %22 $text
                          //|   }
  }
  return text;            //|   %23: externref = slot.read $text
                          //|   return %23
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: f64 = const f64 2
                          //|   %1: externref = intrinsic js.number.box (%0)
                          //|   %2: externref = call @classify (%1)
                          //|   return
                          //| }
