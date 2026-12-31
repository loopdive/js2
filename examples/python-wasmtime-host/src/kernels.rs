// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! PyTorch's kernels as functions of the host. The program is not trusted: every address and every size that it gives is
//! checked against its memory here, before the kernel sees a pointer.
use std::ops::Range;

use wasmtime::{Caller, Error, Linker, Result, bail, format_err};

use crate::Program;

mod native {
    unsafe extern "C" {
        pub fn kernels_use_threads(count: i32);
        pub fn kernels_multiply(
            to: *mut f32,
            a: *const f32,
            b: *const f32,
            rows: i64,
            inner: i64,
            columns: i64,
            by_rows: bool,
        ) -> bool;
        pub fn kernels_softmax(to: *mut f32, x: *const f32, rows: i64, n: i64) -> bool;
        pub fn kernels_gelu(to: *mut f32, x: *const f32, count: i64, with_tanh: bool) -> bool;
        pub fn kernels_layer_norm(
            to: *mut f32,
            x: *const f32,
            scale: *const f32,
            offset: *const f32,
            rows: i64,
            n: i64,
            epsilon: f32,
        ) -> bool;
    }
}

const NUMBER: u64 = size_of::<f32>() as u64;

/// Where `rows` times `columns` numbers from `address` on lie, if all of them are in a memory of `size` bytes.
fn numbers_at(size: usize, address: i32, rows: i32, columns: i32) -> Result<Range<usize>> {
    let start = u64::from(address as u32);
    let (Ok(rows), Ok(columns)) = (u32::try_from(rows), u32::try_from(columns)) else {
        bail!("a size is negative: {rows} x {columns}");
    };
    // Two factors below 2 ** 31 and the size of a number stay below 2 ** 64.
    let end = start + u64::from(rows) * u64::from(columns) * NUMBER;
    if start % NUMBER != 0 {
        bail!("the address {start} is no multiple of {NUMBER}");
    }
    if end > size as u64 {
        bail!("{rows} x {columns} numbers at {start} end outside of the memory of {size} bytes");
    }
    Ok(start as usize..end as usize)
}

/// The program's memory during one call. It can't move or grow meanwhile, since the program waits.
struct Numbers<'a>(&'a mut [u8]);

impl<'a> Numbers<'a> {
    fn of(caller: &'a mut Caller<'_, Program>) -> Result<Self> {
        let memory = caller
            .data()
            .memory
            .ok_or_else(|| format_err!("the program has no memory yet"))?;
        Ok(Self(memory.data_mut(caller)))
    }

    /// The pointer is good for `rows` times `columns` numbers.
    fn at(&mut self, address: i32, rows: i32, columns: i32) -> Result<*mut f32> {
        let range = numbers_at(self.0.len(), address, rows, columns)?;
        Ok(self.0[range].as_mut_ptr().cast())
    }

    fn at_or_null(&mut self, address: i32, count: i32) -> Result<*mut f32> {
        if address == 0 {
            Ok(std::ptr::null_mut())
        } else {
            self.at(address, 1, count)
        }
    }
}

fn worked(kernel: &str, result: bool) -> Result<()> {
    if result {
        Ok(())
    } else {
        Err(Error::msg(format!("PyTorch refused {kernel}")))
    }
}

pub fn use_threads(count: i32) {
    unsafe { native::kernels_use_threads(count) }
}

/// Adds the functions that the compiler names in `HOST_KERNELS`, with the parameters that they have inside of a program.
pub fn add_to(linker: &mut Linker<Program>) -> Result<()> {
    // The block is where the kernel inside of a program gathers columns.
    linker.func_wrap(
        "pytorch",
        "multiply",
        |mut caller: Caller<'_, Program>,
         to: i32,
         a: i32,
         b: i32,
         rows: i32,
         inner: i32,
         columns: i32,
         by_rows: i32,
         _block: i32| {
            let mut memory = Numbers::of(&mut caller)?;
            let (to, a) = (memory.at(to, rows, columns)?, memory.at(a, rows, inner)?);
            let b = memory.at(b, inner, columns)?;
            let sizes = (i64::from(rows), i64::from(inner), i64::from(columns));
            worked("multiply", unsafe {
                native::kernels_multiply(to, a, b, sizes.0, sizes.1, sizes.2, by_rows != 0)
            })
        },
    )?;
    linker.func_wrap(
        "pytorch",
        "softmax",
        |mut caller: Caller<'_, Program>, to: i32, x: i32, rows: i32, n: i32| {
            let mut memory = Numbers::of(&mut caller)?;
            let (to, x) = (memory.at(to, rows, n)?, memory.at(x, rows, n)?);
            worked("softmax", unsafe {
                native::kernels_softmax(to, x, rows.into(), n.into())
            })
        },
    )?;
    for (name, with_tanh) in [("gelu", false), ("gelu_tanh", true)] {
        linker.func_wrap(
            "pytorch",
            name,
            move |mut caller: Caller<'_, Program>, to: i32, x: i32, count: i32| {
                let mut memory = Numbers::of(&mut caller)?;
                let (to, x) = (memory.at(to, 1, count)?, memory.at(x, 1, count)?);
                worked(name, unsafe {
                    native::kernels_gelu(to, x, count.into(), with_tanh)
                })
            },
        )?;
    }
    linker.func_wrap(
        "pytorch",
        "layer_norm",
        |mut caller: Caller<'_, Program>,
         to: i32,
         x: i32,
         scale: i32,
         offset: i32,
         rows: i32,
         n: i32,
         epsilon: f32| {
            let mut memory = Numbers::of(&mut caller)?;
            let (to, x) = (memory.at(to, rows, n)?, memory.at(x, rows, n)?);
            let (scale, offset) = (memory.at_or_null(scale, n)?, memory.at_or_null(offset, n)?);
            worked("layer_norm", unsafe {
                native::kernels_layer_norm(to, x, scale, offset, rows.into(), n.into(), epsilon)
            })
        },
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::numbers_at;

    const SIZE: usize = 65536;

    #[test]
    fn takes_what_lies_inside() {
        assert_eq!(numbers_at(SIZE, 16, 2, 3).unwrap(), 16..40);
        assert_eq!(numbers_at(SIZE, 0, 1, 16384).unwrap(), 0..SIZE);
        assert_eq!(numbers_at(SIZE, 65536, 0, 7).unwrap(), SIZE..SIZE);
    }

    #[test]
    fn refuses_what_does_not() {
        for (address, rows, columns) in [
            (4, 1, 16384),
            (65536, 1, 1),
            (-4, 1, 1),
            (0, -1, 1),
            (0, 1, -1),
            (0, i32::MIN, i32::MIN),
            (0, i32::MAX, i32::MAX),
            (0, 1 << 30, 4),
            (2, 1, 1),
        ] {
            assert!(
                numbers_at(SIZE, address, rows, columns).is_err(),
                "{address} {rows} {columns}"
            );
        }
    }
}
