using FantasyPilotMike.Simulation;

namespace FantasyPilotMikeTests;

/// <summary>
/// The SIMD kernels must keep the same lanes as the scalar predicate, including a distance
/// sitting on the limit, a short tail, and an unaligned start.
/// </summary>
public sealed class DistanceKernelTests
{
    [Test]
    public void SupportedKernels_MatchScalarHitsAndDistances()
    {
        var xs = new float[40];
        var ys = new float[40];
        for (var i = 0; i < xs.Length; i++)
        {
            xs[i] = (i % 5) switch
            {
                0 => 10f,
                1 => 50f,
                2 => -50f,
                3 => 80f,
                _ => 0f,
            };
            ys[i] = 0f;
        }

        // Both components, on the radius and past it. One quiet NaN in a middle lane.
        xs[4] = 0f;
        ys[4] = 50f;
        xs[5] = 50f;
        ys[5] = 50f;
        xs[7] = float.NaN;

        const float limit = 2500f;
        var scalar = new DistanceScanner<ScalarDistance>();
        if (SseDistance.IsSupported)
            Compare(scalar, new DistanceScanner<SseDistance>(), xs, ys, limit);
        if (Avx2Distance.IsSupported)
            Compare(scalar, new DistanceScanner<Avx2Distance>(), xs, ys, limit);
        if (Avx512Distance.IsSupported)
            Compare(scalar, new DistanceScanner<Avx512Distance>(), xs, ys, limit);
    }

    private static void Compare(DistanceScanner scalar, DistanceScanner wider, float[] xs, float[] ys, float limit)
    {
        (int Start, int End)[] ranges =
        [
            (0, 0),
            (0, 1),
            (3, 3),
            (1, 18),
            (2, 10),
            (0, 32),
        ];

        foreach (var (start, end) in ranges)
        {
            var expectedHits = new List<int>();
            var expectedDist = new List<float>();
            var actualHits = new List<int>();
            var actualDist = new List<float>();
            scalar.Collect(xs, ys, start, end, sx: 0f, sy: 0f, limit, expectedHits, expectedDist);
            wider.Collect(xs, ys, start, end, sx: 0f, sy: 0f, limit, actualHits, actualDist);

            Assert.That(actualHits, Is.EqualTo(expectedHits), $"hits {start}..{end}");
            Assert.That(actualDist, Has.Count.EqualTo(expectedDist.Count), $"distances {start}..{end}");
            for (var i = 0; i < expectedDist.Count; i++)
            {
                if (float.IsNaN(expectedDist[i]) || float.IsNaN(actualDist[i]))
                {
                    Assert.That(float.IsNaN(actualDist[i]), Is.True, $"NaN lane {actualHits[i]}");
                    continue;
                }

                Assert.That(
                    BitConverter.SingleToInt32Bits(actualDist[i]),
                    Is.EqualTo(BitConverter.SingleToInt32Bits(expectedDist[i])),
                    $"d2 bits at {actualHits[i]}");
            }
        }
    }
}
