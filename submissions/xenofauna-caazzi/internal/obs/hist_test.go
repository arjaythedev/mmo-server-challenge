package obs

import "testing"

func TestHistogramBuckets(t *testing.T) {
	cases := []struct {
		us     uint64
		bucket int
	}{
		{0, 0}, {50, 0}, {51, 1}, {100, 1}, {101, 2}, {250, 2}, {251, 3},
		{500, 3}, {501, 4}, {1000, 4}, {1001, 5}, {2000, 5}, {2001, 6},
		{5000, 6}, {5001, 7}, {10000, 7}, {10001, 8}, {15000, 8},
		{15001, 9}, {20000, 9}, {20001, 10}, {30000, 10}, {30001, 11},
		{40000, 11}, {40001, 12}, {50000, 12}, {50001, 13}, {75000, 13},
		{75001, 14}, {100000, 14}, {100001, 15}, {150000, 15},
		{150001, 16}, {200000, 16}, {200001, 17}, {250000, 17},
		{250001, 18}, {500000, 18}, {500001, 19}, {1000000, 19},
		{1000001, 20}, {2000000, 20}, {2000001, overflowBucket},
	}
	for _, c := range cases {
		var h Histogram
		h.Observe(c.us)
		for i, got := range h.Buckets {
			want := uint64(0)
			if i == c.bucket {
				want = 1
			}
			if got != want {
				t.Fatalf("Observe(%d): bucket %d = %d, want %d (all buckets %v)",
					c.us, i, got, want, h.Buckets)
			}
		}
	}
}

func TestHistogramCountSumMax(t *testing.T) {
	var h Histogram
	samples := []uint64{5, 50, 500, 5001, 90000}
	var sum, max uint64
	for _, us := range samples {
		h.Observe(us)
		sum += us
		if us > max {
			max = us
		}
	}
	if h.Count != uint64(len(samples)) {
		t.Fatalf("Count = %d, want %d", h.Count, len(samples))
	}
	if h.Sum != sum {
		t.Fatalf("Sum = %d, want %d", h.Sum, sum)
	}
	if h.Max != max {
		t.Fatalf("Max = %d, want %d", h.Max, max)
	}
}

func TestHistogramPercentile(t *testing.T) {
	var empty Histogram
	if got := empty.Percentile(0.5); got != 0 {
		t.Fatalf("empty percentile = %d, want 0", got)
	}

	var h Histogram
	// One sample in bucket 0, 2, 6, and overflow.
	for _, us := range []uint64{10, 150, 3000, 60000} {
		h.Observe(us)
	}

	cases := []struct {
		q    float64
		want uint64
	}{
		{0, 50},
		{0.25, 50},
		{0.26, 250},
		{0.5, 250},
		{0.75, 5000},
		{0.76, 75000},
		{0.95, 75000},
		{0.99, 75000},
		{1, 75000},
		{-1, 50},
		{2, 75000},
	}
	for _, c := range cases {
		if got := h.Percentile(c.q); got != c.want {
			t.Errorf("Percentile(%v) = %d, want %d", c.q, got, c.want)
		}
	}
}

func TestHistogramPercentileOverflow(t *testing.T) {
	var h Histogram
	h.Observe(3_000_001)
	if got := h.Percentile(0.5); got != 3_000_001 {
		t.Fatalf("overflow percentile = %d, want Max 3000001", got)
	}
}

func TestHistogramTailResolution(t *testing.T) {
	// Samples in the 10-100 ms transition and the 100 ms-2 s tail must land in
	// distinct buckets so percentiles do not collapse them into 50/100 ms.
	samples := []struct {
		us     uint64
		bucket int
	}{
		{12_000, 8},  // 10-15 ms
		{25_000, 10}, // 20-30 ms
		{35_000, 11}, // 30-40 ms
		{45_000, 12}, // 40-50 ms
		{65_000, 13}, // 50-75 ms
		{90_000, 14}, // 75-100 ms
		{120_000, 15},
		{300_000, 18},
		{750_000, 19},
		{1_500_000, 20},
		{2_000_000, 20},
		{2_000_001, overflowBucket},
	}
	for _, c := range samples {
		var h Histogram
		h.Observe(c.us)
		if h.Buckets[c.bucket] != 1 {
			t.Errorf("Observe(%d): bucket %d = %d, want 1 (all buckets %v)",
				c.us, c.bucket, h.Buckets[c.bucket], h.Buckets)
		}
	}
}

func TestHistogramMerge(t *testing.T) {
	var a, b Histogram
	a.Observe(60)
	a.Observe(400)
	a.Observe(3_000_001)
	b.Observe(90)
	b.Observe(1500)
	a.merge(b)

	if a.Count != 5 || a.Sum != 60+400+3_000_001+90+1500 {
		t.Fatalf("merged Count/Sum = %d/%d", a.Count, a.Sum)
	}
	if a.Max != 3_000_001 {
		t.Fatalf("merged Max = %d, want 3000001", a.Max)
	}
	var total uint64
	for _, n := range a.Buckets {
		total += n
	}
	if total != a.Count {
		t.Fatalf("merged bucket total = %d, want Count %d", total, a.Count)
	}

	// Merging into a histogram with the larger Max keeps that Max.
	var c, d Histogram
	c.Observe(5000)
	d.Observe(25)
	c.merge(d)
	if c.Max != 5000 || c.Count != 2 || c.Sum != 5025 {
		t.Fatalf("merged into larger = Count %d Sum %d Max %d, want 2/5025/5000",
			c.Count, c.Sum, c.Max)
	}
}
