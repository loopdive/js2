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
                          //|     slot.write %3 $__switch_number_key
                          //|     %4: externref = slot.read $__switch_number_value
                          //|     %5: bool = intrinsic js.value.is_number (%4)
                          //|     if.stmt %5
                          //|     then {
                          //|       %6: externref = slot.read $__switch_number_value
                          //|       %7: f64 = intrinsic js.number.unbox (%6)
                          //|       %8: i32 = unary i32.trunc_sat_f64_s %7
                          //|       %9: f64 = unary f64.convert_i32_s %8
                          //|       %10: i32 = binary f64.eq %7, %9
                          //|       %11: i32 = select %10, %8, %3
                          //|       slot.write %11 $__switch_number_key
                          //|     } else {
                          //|     }
                          //|     %12: i32 = slot.read $__switch_number_key
                          //|     switch %12 breakLabel=0 discSlot=$__switch_disc tests=[1, 2, null]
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
                          //|     %20: externref = coerce.to_externref %19
                          //|     %21: bool = intrinsic js.value.is_string (%18)
                          //|     %22: string = if %21
                          //|     then {
                          //|       %23: string = intrinsic js.value.as_string (%18)
                          //|     } else {
                          //|       %24: bool = intrinsic js.value.is_number (%18)
                          //|       %25: string = if %24
                          //|       then {
                          //|         %26: f64 = intrinsic js.number.unbox (%18)
                          //|         %27: string = call @async.number.to-string (%26)
                          //|       } else {
                          //|         %28: bool = intrinsic js.value.is_boolean (%18)
                          //|         %29: string = if %28
                          //|         then {
                          //|           %30: bool = intrinsic js.value.to_boolean (%18)
                          //|           %31: string = if %30
                          //|           then {
                          //|             %32: string = string.const "true"
                          //|           } else {
                          //|             %33: string = string.const "false"
                          //|           } thenValue=%32 elseValue=%33
                          //|         } else {
                          //|           %34: bool = intrinsic js.extern.is_undefined (%18)
                          //|           %35: string = if %34
                          //|           then {
                          //|             %36: string = string.const "undefined"
                          //|           } else {
                          //|             %37: string = string.const "null"
                          //|           } thenValue=%36 elseValue=%37
                          //|         } thenValue=%31 elseValue=%35
                          //|       } thenValue=%27 elseValue=%29
                          //|     } thenValue=%23 elseValue=%25
                          //|     %38: string = intrinsic js.value.as_string (%20)
                          //|     %39: string = string.concat %22, %38 concatMode=immutable
                          //|     %40: externref = coerce.to_externref %39
                          //|     slot.write %40 $text
                          //|   }
  }
  return text;            //|   %41: externref = slot.read $text
                          //|   return %41
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: f64 = const f64 2
                          //|   %1: externref = intrinsic js.number.box (%0)
                          //|   %2: externref = call @classify (%1)
                          //|   return
                          //| }
