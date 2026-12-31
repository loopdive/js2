// A closure that writes a variable of its function.
function counter() { //| func @counter() -> externref {
  let count = 0;     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
  return () => {     //|   %2: closure()->f64 = closure.new @counter__closure_0 (%1) captureFieldTypes=[boxed<f64>] signature=closure()->f64
                     //|   %3: callable()->f64 = coerce.to_externref %2
                     //|   %4: externref = coerce.to_externref %3
                     //|   %5: string = string.const ""
                     //|   %6: externref = coerce.to_externref %5
                     //|   %7: i32 = const i32 0
                     //|   %8: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %0, %7, %8)
                     //|   %9: callable()->f64 = coerce.to_externref %2
                     //|   %10: externref = coerce.to_externref %9
                     //|   return %10
                     //| }
                     //| func @counter__closure_0(%0: closure()->f64 __self) -> f64 {
                     //|   %1: boxed<f64> = closure.cap %0 index=0
    count += 1;      //|   %2: f64 = refcell.get %1
                     //|   %3: f64 = const f64 1
                     //|   %4: f64 = binary f64.add %2, %3
                     //|   refcell.set %1, %4
    return count;    //|   return %4
                     //| }
  };
}
counter()();         //| func @<module-init>() {
                     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
                     //|   %2: closure()->f64 = closure.new @counter__closure_0 (%1) captureFieldTypes=[boxed<f64>] signature=closure()->f64
                     //|   %3: callable()->f64 = coerce.to_externref %2
                     //|   %4: externref = coerce.to_externref %3
                     //|   %5: string = string.const ""
                     //|   %6: externref = coerce.to_externref %5
                     //|   %7: i32 = const i32 0
                     //|   %8: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %0, %7, %8)
                     //|   %9: callable()->f64 = coerce.to_externref %2
                     //|   %10: externref = coerce.to_externref %9
                     //|   %11: externref = coerce.to_externref %10
                     //|   %12: callable()->f64 = coerce.to_externref %11 isKnownCallable=true
                     //|   %13: f64 = closure.call %12, ()
                     //|   return
                     //| }
