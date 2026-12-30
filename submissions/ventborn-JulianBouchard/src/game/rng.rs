pub struct Rng(pub u64);

impl Rng {
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    pub fn fraction(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }

    pub fn index_below(&mut self, count: usize) -> usize {
        (self.next_u64() % count as u64) as usize
    }

    pub fn weighted_index(&mut self, weights: &[u64]) -> usize {
        let draw = self.next_u64() % weights.iter().sum::<u64>();
        index_of_weight(weights, draw)
    }
}

fn index_of_weight(weights: &[u64], mut draw: u64) -> usize {
    for (index, &weight) in weights.iter().enumerate() {
        if draw < weight {
            return index;
        }
        draw -= weight;
    }
    panic!("the draw must be below the sum of the weights");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_index_is_drawn_exactly_as_often_as_its_weight() {
        let weights = [600, 250, 100, 40, 9, 1];
        let mut count = [0; 6];
        (0..1000).for_each(|draw| count[index_of_weight(&weights, draw)] += 1);
        assert_eq!(count, weights);
    }
}
