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
                          //|     %20: bool = intrinsic js.value.is_string (%18)
                          //|     %21: string = if %20
                          //|     then {
                          //|       %22: string = intrinsic js.value.as_string (%18)
                          //|     } else {
                          //|       %23: bool = intrinsic js.value.is_number (%18)
                          //|       %24: string = if %23
                          //|       then {
                          //|         %25: f64 = intrinsic js.number.unbox (%18)
                          //|         %26: string = call @async.number.to-string (%25)
                          //|       } else {
                          //|         %27: bool = intrinsic js.value.is_boolean (%18)
                          //|         %28: string = if %27
                          //|         then {
                          //|           %29: bool = intrinsic js.value.to_boolean (%18)
                          //|           %30: string = if %29
                          //|           then {
                          //|             %31: string = string.const "true"
                          //|           } else {
                          //|             %32: string = string.const "false"
                          //|           } thenValue=%31 elseValue=%32
                          //|         } else {
                          //|           %33: bool = intrinsic js.extern.is_undefined (%18)
                          //|           %34: string = if %33
                          //|           then {
                          //|             %35: string = string.const "undefined"
                          //|           } else {
                          //|             %36: string = string.const "null"
                          //|           } thenValue=%35 elseValue=%36
                          //|         } thenValue=%30 elseValue=%34
                          //|       } thenValue=%26 elseValue=%28
                          //|     } thenValue=%22 elseValue=%24
                          //|     %37: string = string.concat %21, %19 concatMode=immutable
                          //|     %38: externref = coerce.to_externref %37
                          //|     slot.write %38 $text
                          //|   }
  }
  return text;            //|   %39: externref = slot.read $text
                          //|   return %39
                          //| }
}
classify(2);              //| func @<module-init>() {
                          //|   %0: f64 = const f64 2
                          //|   %1: externref = intrinsic js.number.box (%0)
                          //|   %2: externref = call @classify (%1)
                          //|   return
                          //| }
