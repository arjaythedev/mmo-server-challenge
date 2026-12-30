use super::protocol::*;

const MAX_NAME_LENGTH: usize = 16;

#[derive(Debug, PartialEq, Clone)]
pub enum Input {
    Hello(String),
    Move { seq: u32, dx: f32, dy: f32 },
    Use { seq: u32 },
    Layer { layer: u8 },
    ChoosePart { pick: u8, side: u8 },
    ChooseManually,
    Evolve { pick: u8 },
    LayEgg { kept_side: u8 },
    FinishSoup { traits: [u8; 4] },
}

pub fn read_inputs(mut frames: &[u8], mut each: impl FnMut(Input)) -> Result<(), &'static str> {
    while !frames.is_empty() {
        if frames.len() < 3 {
            return Err("frame cut short");
        }
        let length = u16_at(frames, 0) as usize;
        if length == 0 || frames.len() < 2 + length {
            return Err("bad frame length");
        }
        let (op, body) = (frames[2], &frames[3..2 + length]);
        if let Some(input) = read_input(op, body) {
            each(input);
        } else if op < FIRST_EXTENSION_OP {
            return Err("unknown or malformed core frame");
        }
        frames = &frames[2 + length..];
    }
    Ok(())
}

fn read_input(op: u8, body: &[u8]) -> Option<Input> {
    Some(match (op, body.len()) {
        (OP_HELLO, length) if length >= 1 && length == 1 + body[0] as usize => Input::Hello(clean_name(&body[1..])),
        (OP_MOVE, 12) => Input::Move {
            seq: u32_at(body, 0),
            dx: f32_at(body, 4),
            dy: f32_at(body, 8),
        },
        (OP_USE, 4) => Input::Use { seq: u32_at(body, 0) },
        (OP_LAYER, 5) => Input::Layer { layer: body[4] },
        (OP_CHOOSE_PART, 2) => Input::ChoosePart {
            pick: body[0],
            side: body[1],
        },
        (OP_CHOOSE_MANUALLY, 0) => Input::ChooseManually,
        (OP_EVOLVE, 1) => Input::Evolve { pick: body[0] },
        (OP_LAY_EGG, 1) => Input::LayEgg { kept_side: body[0] },
        (OP_FINISH_SOUP, 4) => Input::FinishSoup {
            traits: [body[0], body[1], body[2], body[3]],
        },
        _ => return None,
    })
}

fn clean_name(raw: &[u8]) -> String {
    let name: String = raw
        .iter()
        .map(|&b| b as char)
        .filter(|c| c.is_ascii_alphanumeric() || " _-.".contains(*c))
        .collect();
    if name.len() > MAX_NAME_LENGTH {
        String::new()
    } else {
        name
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_core_frames_are_refused_and_unknown_extensions_ignored() {
        let mut inputs = vec![];
        assert!(read_inputs(&[0, 0], |i| inputs.push(i)).is_err());
        assert!(read_inputs(&[1, 0, 0x55], |i| inputs.push(i)).is_err());
        assert!(read_inputs(&[6, 0, 0x03, 1, 0, 0, 0, 9], |i| inputs.push(i)).is_err());
        assert!(read_inputs(&[3, 0, 0xC0, 1, 2, 5, 0, 0x03, 7, 0, 0, 0], |i| inputs.push(i)).is_ok());
        assert_eq!(inputs, [Input::Use { seq: 7 }]);
    }
}
