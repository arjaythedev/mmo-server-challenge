pub const KIND_HELLO: u8 = 1;
pub const KIND_CHALLENGE: u8 = 2;
pub const KIND_CONNECT: u8 = 3;
pub const KIND_ACCEPT: u8 = 4;
pub const KIND_DATA: u8 = 5;
pub const KIND_BYE: u8 = 6;

pub const DATA_HEADER_BYTES: usize = 21;
pub const MESSAGE_COUNT_OFFSET: usize = 19;
pub const MESSAGE_HEADER_BYTES: usize = 6;
pub const MAX_MESSAGE_BYTES: usize = 1300;
pub const RECORD_BYTES: usize = 13;

pub const OP_HELLO: u8 = 0x01;
pub const OP_MOVE: u8 = 0x02;
pub const OP_USE: u8 = 0x03;
pub const OP_LAYER: u8 = 0x04;
pub const OP_CHOOSE_PART: u8 = 0xB0;
pub const OP_CHOOSE_MANUALLY: u8 = 0xB1;
pub const OP_EVOLVE: u8 = 0xB2;
pub const OP_FINISH_SOUP: u8 = 0xB3;
pub const OP_LAY_EGG: u8 = 0xB4;
pub const FIRST_EXTENSION_OP: u8 = 0xA0;

pub const OP_WELCOME: u8 = 0x81;
pub const OP_STATE: u8 = 0x82;
pub const OP_LEAVE: u8 = 0x83;
pub const OP_INFO: u8 = 0x84;
pub const OP_USE_RESULT: u8 = 0x85;
pub const OP_HOTSPOT: u8 = 0x86;
pub const OP_TICK_END: u8 = 0x87;
pub const OP_REJECT: u8 = 0x88;
pub const OP_FOOD_IN_CELL: u8 = 0xA1;
pub const OP_FOOD_REMOVED: u8 = 0xA2;
pub const OP_FOOD_ADDED: u8 = 0xA3;
pub const OP_PROGRESS: u8 = 0xA4;
pub const OP_APPEARANCE: u8 = 0xA5;
pub const OP_HEALTH: u8 = 0xA6;
pub const OP_HIT: u8 = 0xA7;
pub const OP_BOUNCE: u8 = 0xA8;
pub const OP_DEATH: u8 = 0xA9;
pub const OP_SHOT: u8 = 0xAA;

pub const REJECT_COOLDOWN: u8 = 15;
pub const REJECT_LAYER_BLOCKED: u8 = 16;
pub const REJECT_LAYER_LOCKED: u8 = 17;

pub fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

pub fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

pub fn u64_at(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}

pub fn f32_at(bytes: &[u8], at: usize) -> f32 {
    f32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}
