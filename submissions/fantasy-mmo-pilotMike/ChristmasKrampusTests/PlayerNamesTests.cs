using ChristmasKrampus.Net;

namespace ChristmasKrampusTests;

public sealed class PlayerNamesTests
{
    [Test]
    public void Sanitize_StripsDisallowed_AndRejectsEmptyOrTooLong()
    {
        using (Assert.EnterMultipleScope())
        {
            Assert.That(PlayerNames.Sanitize("Ada_Lovelace", 3), Is.EqualTo("Ada_Lovelace"));
            Assert.That(PlayerNames.Sanitize("A!b@c#", 3), Is.EqualTo("Abc"));
            Assert.That(PlayerNames.Sanitize("!!!", 3), Is.EqualTo("p3"));
            Assert.That(PlayerNames.Sanitize(new string('x', 17), 9), Is.EqualTo("p9"));
            Assert.That(PlayerNames.Sanitize("ok-name_.1", 1), Is.EqualTo("ok-name_.1"));
        }

    }
}
