using System.Net;
using FantasyPilotMike.Net;
using FantasyPilotMike.Transport;

namespace FantasyPilotMikeTests;

public sealed class CookieJarTests
{
    [Test]
    public void Challenge_IsShorterThanHelloMin()
    {
        var challenge = Wire.Challenge(nonce: 1, cookie: 2);
        Assert.That(challenge.Length, Is.EqualTo(Opcodes.ChallengeBytes));
        Assert.That(challenge.Length, Is.LessThan(Opcodes.HelloMinBytes));
    }

    [Test]
    public void Validate_AcceptsCurrentAndPreviousEpoch_RejectsStaleAndWrong()
    {
        var secret = Enumerable.Repeat((byte)0xAB, 32).ToArray();
        var jar = new CookieJar(secret, startedUnixSeconds: 1_000);
        var ep = new IPEndPoint(IPAddress.Loopback, 7000);
        const ulong nonce = 99;

        var epoch0 = jar.Epoch(1_000);
        Assert.That(epoch0, Is.Zero);
        var cookie0 = jar.Cookie(ep, nonce, epoch0);
        Assert.That(jar.Validate(ep, nonce, cookie0, 1_000), Is.True);

        // Advance into epoch 1; previous epoch cookie still accepted.
        var nowEpoch1 = 1_000 + 10;
        using (Assert.EnterMultipleScope())
        {
            Assert.That(jar.Epoch(nowEpoch1), Is.EqualTo(1u));
            Assert.That(jar.Validate(ep, nonce, cookie0, nowEpoch1), Is.True);
        }


        var cookie1 = jar.Cookie(ep, nonce, 1);
        Assert.That(jar.Validate(ep, nonce, cookie1, nowEpoch1), Is.True);

        // Epoch 0 cookie is stale once we are in epoch 2.
        var nowEpoch2 = 1_000 + 20;
        Assert.That(jar.Validate(ep, nonce, cookie0, nowEpoch2), Is.False);

        var other = new IPEndPoint(IPAddress.Loopback, 7001);
        using (Assert.EnterMultipleScope())
        {
            Assert.That(jar.Validate(other, nonce, cookie1, nowEpoch1), Is.False);
            Assert.That(jar.Validate(ep, nonce + 1, cookie1, nowEpoch1), Is.False);
        }

    }

    [Test]
    public void AllocateSessionId_IsOdd()
    {
        var jar = new CookieJar(new byte[32], 0);
        var id = jar.AllocateSessionId(new IPEndPoint(IPAddress.Loopback, 1), nonce: 5);
        Assert.That(id & 1, Is.EqualTo(1u));
    }
}
