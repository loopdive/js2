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
                          //|     %11: bool = intrinsic js.value.is_string (%9)
                          //|     %12: string = if %11
                          //|     then {
                          //|       %13: string = intrinsic js.value.as_string (%9)
                          //|     } else {
                          //|       %14: bool = intrinsic js.value.is_number (%9)
                          //|       %15: string = if %14
                          //|       then {
                          //|         %16: f64 = intrinsic js.number.unbox (%9)
                          //|         %17: string = call @async.number.to-string (%16)
                          //|       } else {
                          //|         %18: bool = intrinsic js.value.is_boolean (%9)
                          //|         %19: string = if %18
                          //|         then {
                          //|           %20: bool = intrinsic js.value.to_boolean (%9)
                          //|           %21: string = if %20
                          //|           then {
                          //|             %22: string = string.const "true"
                          //|           } else {
                          //|             %23: string = string.const "false"
                          //|           } thenValue=%22 elseValue=%23
                          //|         } else {
                          //|           %24: bool = intrinsic js.extern.is_undefined (%9)
                          //|           %25: string = if %24
                          //|           then {
                          //|             %26: string = string.const "undefined"
                          //|           } else {
                          //|             %27: string = string.const "null"
                          //|           } thenValue=%26 elseValue=%27
                          //|         } thenValue=%21 elseValue=%25
                          //|       } thenValue=%17 elseValue=%19
                          //|     } thenValue=%13 elseValue=%15
                          //|     %28: string = string.concat %12, %10 concatMode=immutable
                          //|     %29: externref = coerce.to_externref %28
                          //|     slot.write %29 $text
                          //|   }
  }
  return text;            //|   %30: externref = slot.read $text
                          //|   %31: string = intrinsic js.value.as_string (%30)
                          //|   return %31
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: i32 = const i32 2
                          //|   %1: string = call @classify (%0)
                          //|   return
                          //| }
