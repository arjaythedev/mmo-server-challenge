namespace ChristmasKrampusTests;

public class ProjectSmokeTests
{
    [Test]
    public void ServerAssemblyLoads()
    {
        var asm = typeof(ChristmasKrampus.KrampusAssembly).Assembly;
        Assert.That(asm.GetName().Name, Is.EqualTo("ChristmasKrampus"));
    }
}
