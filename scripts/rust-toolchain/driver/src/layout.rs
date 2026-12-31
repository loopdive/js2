// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! What the back half has to know about a type: its size, and the numbers it is made of if it can live outside memory.
use rustc_abi::{BackendRepr, FieldsShape, Float, Primitive, Scalar, Size, Variants};
use rustc_middle::ty::layout::{HasTypingEnv, TyAndLayout};
use rustc_middle::ty::{self, Ty};
use serde_json::{Value, json};

use crate::program::Program;

/// More numbers than this stay in memory, as with a large number of parameters nothing is gained.
const MOST_PIECES: usize = 8;

/// One number of a value, with its place in the value's bytes.
#[derive(Clone, Copy, PartialEq)]
pub struct Piece {
    pub offset: u64,
    pub kind: &'static str,
}

impl Piece {
    fn end(&self) -> u64 {
        self.offset + self.kind[1..].parse::<u64>().unwrap() / 8
    }
}

fn number(primitive: Primitive) -> Option<&'static str> {
    use rustc_abi::Integer::*;
    Some(match primitive {
        Primitive::Int(I8, signed) => if signed { "i8" } else { "u8" },
        Primitive::Int(I16, signed) => if signed { "i16" } else { "u16" },
        Primitive::Int(I32, _) => "i32",
        Primitive::Int(I64, _) => "i64",
        Primitive::Float(Float::F32) => "f32",
        Primitive::Float(Float::F64) => "f64",
        Primitive::Pointer(_) => "i32",
        Primitive::Int(I128, _) | Primitive::Float(_) => return None,
    })
}

/// The pieces of a scalar; one of 128 bits is two.
pub fn scalar_pieces(scalar: Scalar, offset: Size) -> Option<Vec<Piece>> {
    let offset = offset.bytes();
    if let Primitive::Int(rustc_abi::Integer::I128, _) = scalar.primitive() {
        return Some(vec![Piece { offset, kind: "i64" }, Piece { offset: offset + 8, kind: "i64" }]);
    }
    number(scalar.primitive()).map(|kind| vec![Piece { offset, kind }])
}

impl<'tcx> Program<'tcx> {
    pub fn layout(&self, ty: Ty<'tcx>) -> TyAndLayout<'tcx> {
        self.tcx.layout_of(self.typing_env().as_query_input(ty)).unwrap_or_else(|e| panic!("no layout for {ty}: {e}"))
    }

    /// None: a value of this type is always in memory.
    pub fn pieces(&self, layout: TyAndLayout<'tcx>) -> Option<Vec<Piece>> {
        if layout.is_zst() {
            return Some(vec![]);
        }
        match layout.backend_repr {
            BackendRepr::Scalar(scalar) => scalar_pieces(scalar, Size::ZERO),
            BackendRepr::ScalarPair { a, b, b_offset } => {
                let mut pieces = scalar_pieces(a, Size::ZERO)?;
                pieces.extend(scalar_pieces(b, b_offset)?);
                Some(pieces)
            }
            BackendRepr::Memory { sized: true } => {
                let mut pieces = vec![];
                match layout.variants {
                    Variants::Single { .. } => self.add_fields(layout, &mut pieces)?,
                    Variants::Multiple { ref variants, .. } => {
                        // The field that says which variant it is belongs to all of them.
                        self.add_fields(layout, &mut pieces)?;
                        for variant in variants.indices() {
                            self.add_fields(layout.for_variant(self, variant), &mut pieces)?;
                        }
                    }
                    Variants::Empty => return None,
                }
                pieces.sort_by_key(|piece| piece.offset);
                (pieces.len() <= MOST_PIECES).then_some(pieces)
            }
            _ => None,
        }
    }

    /// None: a field is no list of numbers, or shares bytes with another kind of number in another variant.
    fn add_fields(&self, layout: TyAndLayout<'tcx>, pieces: &mut Vec<Piece>) -> Option<()> {
        let FieldsShape::Arbitrary { .. } = layout.fields else { return None };
        for field in 0..layout.fields.count() {
            let start = layout.fields.offset(field).bytes();
            for piece in self.pieces(layout.field(self, field))? {
                let piece = Piece { offset: start + piece.offset, ..piece };
                let overlapping = |own: &&Piece| own.offset < piece.end() && piece.offset < own.end();
                match pieces.iter().find(overlapping) {
                    Some(own) if *own != piece => return None,
                    Some(_) => {}
                    None => pieces.push(piece),
                }
            }
        }
        Some(())
    }

    /// The row of a type in the program's table.
    pub fn type_index(&mut self, ty: Ty<'tcx>) -> usize {
        if let Some(&index) = self.type_indexes.get(&ty) {
            return index;
        }
        let layout = self.layout(ty);
        let mut row = json!({ "name": ty.to_string(), "size": layout.size.bytes(), "align": layout.align.abi.bytes() });
        if layout.is_unsized() {
            row["tail"] = self.tail(layout);
        } else if let Some(pieces) = self.pieces(layout) {
            row["pieces"] = pieces.iter().map(|&Piece { offset, kind }| json!([offset, kind])).collect();
        }
        if let ty::Int(_) = ty.kind() {
            row["signed"] = json!(true);
        }
        let index = self.types.len();
        self.types.push(row);
        self.type_indexes.insert(ty, index);
        index
    }

    /// How the size of an unsized value follows from its metadata.
    fn tail(&self, layout: TyAndLayout<'tcx>) -> Value {
        match layout.ty.kind() {
            ty::Slice(element) => json!({ "offset": 0, "element": self.layout(*element).size.bytes() }),
            ty::Str => json!({ "offset": 0, "element": 1 }),
            ty::Dynamic(..) => json!({ "offset": 0 }),
            ty::Foreign(_) => json!({ "offset": 0, "element": 0 }),
            _ => {
                let last = layout.fields.count() - 1;
                let mut tail = self.tail(layout.field(self, last));
                let inner = tail["offset"].as_u64().unwrap();
                tail["offset"] = json!(layout.fields.offset(last).bytes() + inner);
                tail
            }
        }
    }
}
