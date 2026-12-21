using System.Buffers.Binary;
using FantasyPilotMike.Contracts;
using FantasyPilotMike.Net;
using FantasyPilotMike.Simulation;
using FantasyPilotMike.World;
using NUnit.Framework;

namespace FantasyPilotMikeTests;

/// <summary>
/// Differential check of the history AOI prototype against a brute-force oracle: the set
/// within 150 now, who entered and who left versus four ticks ago, and the near set, on a
/// small dense world with moving players and late joiners.
/// </summary>
[TestFixture]
public class HistoryAoiTests
{
    [Test]
    public void Survey_And_Near_Match_BruteForce_OverMovingWorld()
    {
        const int total = 1200;
        var rng = new Random(7);
        var px = new float[total + 1];
        var py = new float[total + 1];
        var joinTick = new int[total + 1];
        for (uint id = 1; id <= total; id++)
        {
            px[id] = 1000f + (float)rng.NextDouble() * 700f;
            py[id] = 1000f + (float)rng.NextDouble() * 700f;
            joinTick[id] = id > 1000 ? 6 + (int)(id % 5) : 0; // 200 late joiners
        }

        var history = new List<(float[] x, float[] y)>();
        var aoi = new HistoryAoi();
        var scratch = new byte[total * ProtocolConstants.StateRecordBytes];
        var checkedSurveys = 0;
        long totalEnter = 0, totalLeave = 0;

        for (var tick = 0; tick < 20; tick++)
        {
            for (uint id = 1; id <= total; id++)
            {
                var dir = rng.NextDouble() * Math.PI * 2;
                px[id] = Math.Clamp(px[id] + (float)Math.Cos(dir) * 5f, 0f, 9999f);
                py[id] = Math.Clamp(py[id] + (float)Math.Sin(dir) * 5f, 0f, 9999f);
            }

            history.Add(((float[])px.Clone(), (float[])py.Clone()));
            var live = Enumerable.Range(1, total).Where(i => joinTick[i] <= tick).Select(i => (uint)i).ToArray();
            BuildGrid(live, px, py, out var cellStart, out var cellCount, out var gx, out var gy, out var gid, out var records);
            aoi.BeginTick((uint)tick, cellStart, cellCount, gx, gy, gid, records, live.Length);

            if (tick < 4)
                continue;

            for (var g = 0; g < live.Length; g += 7)
            {
                var vid = gid[g];
                var vx = gx[g];
                var vy = gy[g];
                var oldPos = history[tick - 4];

                var expectRecords = 0;
                var expectEnter = 0;
                var expectLeave = 0;
                var expectNear = 0;
                var expectIds = new List<uint>();
                var viewerOld = joinTick[vid] <= tick - 4;
                foreach (var pid in live)
                {
                    var dn = Dist2(px[pid], py[pid], vx, vy);
                    var inNow = dn <= 150f * 150f;
                    var pOld = joinTick[pid] <= tick - 4;
                    var inOld = viewerOld && pOld
                        && Dist2(oldPos.x[pid], oldPos.y[pid], oldPos.x[vid], oldPos.y[vid]) <= 150f * 150f;
                    if (inNow)
                    {
                        expectRecords++;
                        expectIds.Add(pid);
                        if (!inOld)
                            expectEnter++;
                    }
                    else if (inOld)
                    {
                        expectLeave++;
                    }

                    if (dn <= 50f * 50f)
                        expectNear++;
                }

                var result = aoi.Survey(g, scratch);
                Assert.That(result.Records, Is.EqualTo(expectRecords), $"records tick {tick} viewer {vid}");
                Assert.That(result.Enter, Is.EqualTo(expectEnter), $"enter tick {tick} viewer {vid}");
                Assert.That(result.Leave, Is.EqualTo(expectLeave), $"leave tick {tick} viewer {vid}");

                var got = new List<uint>();
                for (var i = 0; i < result.Records; i++)
                    got.Add(BinaryPrimitives.ReadUInt32LittleEndian(scratch.AsSpan(i * ProtocolConstants.StateRecordBytes)));
                Assert.That(got.Order().ToArray(), Is.EqualTo(expectIds.Order().ToArray()), $"ids tick {tick} viewer {vid}");

                Assert.That(aoi.Near(g, scratch), Is.EqualTo(expectNear), $"near tick {tick} viewer {vid}");
                totalEnter += result.Enter;
                totalLeave += result.Leave;
                checkedSurveys++;
            }
        }

        Assert.That(checkedSurveys, Is.GreaterThan(1000));
        Assert.That(totalEnter, Is.GreaterThan(100), "test must exercise enters");
        Assert.That(totalLeave, Is.GreaterThan(100), "test must exercise leaves");
    }

    private static float Dist2(float ax, float ay, float bx, float by)
    {
        var dx = ax - bx;
        var dy = ay - by;
        return dx * dx + dy * dy;
    }

    private static void BuildGrid(
        uint[] live, float[] px, float[] py,
        out int[] cellStart, out int[] cellCount, out float[] gx, out float[] gy, out uint[] gid, out byte[] records)
    {
        cellStart = new int[SpatialGrid.CellCount];
        cellCount = new int[SpatialGrid.CellCount];
        foreach (var id in live)
            cellCount[SpatialGrid.CellOf(py[id]) * SpatialGrid.GridSize + SpatialGrid.CellOf(px[id])]++;
        var acc = 0;
        for (var c = 0; c < cellStart.Length; c++)
        {
            cellStart[c] = acc;
            acc += cellCount[c];
        }

        var cursor = new int[SpatialGrid.CellCount];
        gx = new float[live.Length];
        gy = new float[live.Length];
        gid = new uint[live.Length];
        records = new byte[live.Length * ProtocolConstants.StateRecordBytes];
        foreach (var id in live)
        {
            var cell = SpatialGrid.CellOf(py[id]) * SpatialGrid.GridSize + SpatialGrid.CellOf(px[id]);
            var at = cellStart[cell] + cursor[cell]++;
            gx[at] = px[id];
            gy[at] = py[id];
            gid[at] = id;
            Wire.WriteStateRecord(records.AsSpan(at * ProtocolConstants.StateRecordBytes, ProtocolConstants.StateRecordBytes), id, px[id], py[id], 0);
        }
    }
}
