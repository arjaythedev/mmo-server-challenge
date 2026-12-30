use std::f32::consts::{PI, TAU};

pub fn normalize(dx: f32, dy: f32) -> (f32, f32) {
    let length = (dx * dx + dy * dy).sqrt();
    if length > 1e-6 && length.is_finite() {
        (dx / length, dy / length)
    } else {
        (0.0, 0.0)
    }
}

pub fn wrap_angle(angle: f32) -> f32 {
    (angle + PI).rem_euclid(TAU) - PI
}

#[inline(always)]
pub fn distance_squared(a: (f32, f32), b: (f32, f32)) -> f32 {
    (a.0 - b.0) * (a.0 - b.0) + (a.1 - b.1) * (a.1 - b.1)
}
