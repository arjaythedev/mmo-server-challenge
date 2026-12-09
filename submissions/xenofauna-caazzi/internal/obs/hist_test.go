package obs

import "testing"

func TestHistogramBuckets(t *testing.T) {
	cases := []struct {
		us     uint64
		bucket int
	}{
		{0, 0}, {50, 0}, {51, 1}, {100, 1}, {101, 2}, {250, 2}, {251, 3},
		{500, 3}, {501, 4}, {1000, 4}, {1001, 5}, {2000, 5}, {2001, 6},
		{5000, 6}, {5001, 7}, {10000, 7}, {10001, 8}, {20000, 8},
		{20001, 9}, {50000, 9}, {50001, 10}, {1 << 20, 10},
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
		{0.76, 60000},
		{0.95, 60000},
		{0.99, 60000},
		{1, 60000},
		{-1, 50},
		{2, 60000},
	}
	for _, c := range cases {
		if got := h.Percentile(c.q); got != c.want {
			t.Errorf("Percentile(%v) = %d, want %d", c.q, got, c.want)
		}
	}
}

func TestHistogramPercentileOverflow(t *testing.T) {
	var h Histogram
	h.Observe(50001)
	if got := h.Percentile(0.5); got != 50001 {
		t.Fatalf("overflow percentile = %d, want Max 50001", got)
	}
}
