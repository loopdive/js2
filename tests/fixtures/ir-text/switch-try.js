// `switch` with a fall-through, `throw`, `catch` and `finally`.
function classify(code) { //| func @classify(%0: f64 code) -> string {
                          //|   slot $text: externref
                          //|   slot $__switch_disc: f64
                          //|   slot $__catch_error: externref
  let text = "";          //|   %1: string = string.const ""
                          //|   %2: externref = coerce.to_externref %1
                          //|   slot.write %2 $text
  try {                   //|   try
    switch (code) {       //|   body {
                          //|     switch %0 breakLabel=0 discSlot=$__switch_disc tests=[1, 2, null]
                          //|     bodies[0] {
      case 1:
      case 2:
        text = "low";     //|     } bodies[1] {
                          //|       %3: string = string.const "low"
                          //|       %4: externref = coerce.to_externref %3
                          //|       slot.write %4 $text
        break;            //|       br.label label=0 mode=break
      default:
        throw code;       //|     } bodies[2] {
                          //|       %5: externref = intrinsic js.number.box (%0)
                          //|       throw %5
                          //|     }
    }
  } catch (error) {
    text = "other";       //|   } catchClause payloadSlot=$__catch_error {
                          //|     %6: string = string.const "other"
                          //|     %7: externref = coerce.to_externref %6
                          //|     slot.write %7 $text
  } finally {
    text += "!";          //|   } finallyBody {
                          //|     %8: externref = slot.read $text
                          //|     %9: string = string.const "!"
                          //|     %10: externref = coerce.to_externref %9
                          //|     %11: bool = intrinsic js.value.is_string (%8)
                          //|     %12: string = if %11
                          //|     then {
                          //|       %13: string = intrinsic js.value.as_string (%8)
                          //|     } else {
                          //|       %14: bool = intrinsic js.value.is_number (%8)
                          //|       %15: string = if %14
                          //|       then {
                          //|         %16: f64 = intrinsic js.number.unbox (%8)
                          //|         %17: string = call @async.number.to-string (%16)
                          //|       } else {
                          //|         %18: bool = intrinsic js.value.is_boolean (%8)
                          //|         %19: string = if %18
                          //|         then {
                          //|           %20: bool = intrinsic js.value.to_boolean (%8)
                          //|           %21: string = if %20
                          //|           then {
                          //|             %22: string = string.const "true"
                          //|           } else {
                          //|             %23: string = string.const "false"
                          //|           } thenValue=%22 elseValue=%23
                          //|         } else {
                          //|           %24: bool = intrinsic js.extern.is_undefined (%8)
                          //|           %25: string = if %24
                          //|           then {
                          //|             %26: string = string.const "undefined"
                          //|           } else {
                          //|             %27: string = string.const "null"
                          //|           } thenValue=%26 elseValue=%27
                          //|         } thenValue=%21 elseValue=%25
                          //|       } thenValue=%17 elseValue=%19
                          //|     } thenValue=%13 elseValue=%15
                          //|     %28: string = intrinsic js.value.as_string (%10)
                          //|     %29: string = string.concat %12, %28 concatMode=immutable
                          //|     %30: externref = coerce.to_externref %29
                          //|     slot.write %30 $text
                          //|   }
  }
  return text;            //|   %31: externref = slot.read $text
                          //|   %32: string = intrinsic js.value.as_string (%31)
                          //|   return %32
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: f64 = const f64 2
                          //|   %1: string = call @classify (%0)
                          //|   return
                          //| }
