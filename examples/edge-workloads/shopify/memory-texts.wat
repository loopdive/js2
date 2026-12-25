;; What `adapter.wat` calls to carry texts, for a program on linear memory.
;;
;; Such a program tells where the units of a text lie in its own memory (`src/shared/contracts/text-copy-abi.ts`)
;; instead of taking and giving them by calls. The binaryen tools merge these calls into the program.
(module
  (import "program" "__js2b_memory" (memory $texts 1))
  (import "program" "__js2b_begin" (func $begin))
  (import "program" "__js2b_text_create" (func $create (param f64) (result f64)))
  (import "program" "__js2b_text_address" (func $address (result f64)))

  ;; Where the units of the new text lie. Between two units nothing moves them.
  (global $new (mut i32) (i32.const 0))

  ;; A function runs once, so all of its values belong to one call.
  (func $open (call $begin))
  (start $open)

  (func (export "__js2b_text_start") (param $units f64)
    (global.set $new (i32.trunc_f64_u (call $create (local.get $units)))))

  (func (export "__js2b_text_put") (param $index f64) (param $unit f64)
    (i32.store16 (call $place (global.get $new) (local.get $index)) (i32.trunc_f64_u (local.get $unit))))

  ;; Three units in one number, the first one lowest.
  (func (export "__js2b_text_put_pack") (param $index f64) (param $pack f64)
    (local $to i32) (local $units i64)
    (local.set $to (call $place (global.get $new) (local.get $index)))
    (local.set $units (i64.trunc_f64_u (local.get $pack)))
    (i32.store (local.get $to) (i32.wrap_i64 (local.get $units)))
    (i64.store16 offset=4 (local.get $to) (i64.shr_u (local.get $units) (i64.const 32))))

  ;; A unit of the text that `__js2b_text_open` opened.
  (func (export "__js2b_text_unit") (param $index f64) (result f64)
    (f64.convert_i32_u
      (i32.load16_u (call $place (i32.trunc_f64_u (call $address)) (local.get $index)))))

  (func $place (param $text i32) (param $index f64) (result i32)
    (i32.add (local.get $text) (i32.shl (i32.trunc_f64_u (local.get $index)) (i32.const 1)))))
