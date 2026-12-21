using FantasyPilotMike.Contracts;
using FantasyPilotMike.Game;

namespace FantasyPilotMikeTests;

public sealed class BossRosterTests
{
    [Test]
    public void FivePeriods_SantaIsTheOnlyTwoPhaseRow_AndEveryRangeIs150()
    {
        var rows = BossRoster.All.ToArray();
        Assert.That(rows, Has.Length.EqualTo(BossRoster.PeriodCount));
        using (Assert.EnterMultipleScope())
        {
            Assert.That(rows.Select(r => r.Period), Is.EqualTo(new byte[] { 0, 1, 2, 3, 4 }));
            Assert.That(rows.Select(r => r.Name), Is.EqualTo(new[]
            {
                "Grubnas the Goblin King", "Arakokra", "Medusa", "The Tannenbaum", "Santa",
            }));
            Assert.That(rows.Count(r => r.Phases == 2), Is.EqualTo(1));
            Assert.That(rows[BossRoster.SantaPeriod].Phases, Is.EqualTo(2));
            Assert.That(rows.Where(r => r.Period != BossRoster.SantaPeriod).Select(r => r.Phases), Is.All.EqualTo(1));
            Assert.That(rows.Select(r => r.Range), Is.All.EqualTo(ProtocolConstants.EnterRadius));
            Assert.That(rows.Select(r => r.CastId), Is.EqualTo(new byte[] { 0, 1, 2, 3, 4 }));
            Assert.That(rows[BossRoster.SantaPeriod].PhaseCastId, Is.EqualTo(BossRoster.CastKrampus));
            Assert.That(BossRoster.CastKrampus, Is.EqualTo(5));
        }
    }
}
