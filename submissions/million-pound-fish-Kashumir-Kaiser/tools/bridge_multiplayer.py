"""Fresh-account live social/transaction acceptance test against the official bridge.

Run against a normal isolated local server: python3 tools/bridge_multiplayer.py URL
No developer commands, artificial wallet credit, teleportation or server clock changes.
"""
import argparse
import asyncio
import itertools
import math

from bridge_smoke import Angler, fish, flow_solution, physical_ferry, rhythm_targets

DOCK = (9712.5, 7637.5, 0)
REQUESTS = itertools.count(1)


async def rpc(p, op, event, **args):
    # Trade requests have a one-second per-account server-side rate limit.
    # Leave two ticks of transport slack, using authoritative server ticks.
    if hasattr(p, 'last_rpc'):
        await p.until(lambda: p.tick >= p.last_rpc + 22)
    request = next(REQUESTS)
    p.last_rpc = p.tick
    await p.act(op, request=request, **args)
    await p.until(lambda: p.latest.get(event, {}).get('request') == request)
    return p.latest[event]


async def account(p):
    # A resume on the existing connection is a read-only snapshot request.
    for event in ('inventory', 'progression', 'ecology'):
        p.latest.pop(event, None)
    await p.act('resume', token=None)
    await p.until(lambda: all(event in p.latest for event in ('inventory', 'progression', 'ecology')))
    return (dict(p.latest['inventory']), dict(p.latest['progression']['record']), dict(p.latest['ecology']))


async def solo(p):
    p.latest.pop('fight', None)
    await p.act('cast')
    await p.until(lambda: 'fight' in p.latest)
    await fish([p], p)
    return await account(p)


async def license_angler(p):
    # The starter skiff is available immediately. Trade and duel access
    # depend on completing First Fish, independently of boat ownership.
    assert p.latest['inventory']['boat'] and p.latest['inventory']['quest'] == 'available'
    # Call the fleet guide from the stationary skiff at spawn.
    assert p.mode == 1
    await p.act('first_fish', turn_in=False)
    await p.until(lambda: p.latest['inventory']['quest'] == 'active')
    await solo(p)
    assert p.latest['inventory']['quest'] == 'ready'
    material = p.latest['inventory']['material']
    await p.act('first_fish', turn_in=True)
    await p.until(lambda: p.latest['inventory']['quest'] == 'complete')
    assert p.latest['inventory']['boat'] and p.latest['inventory']['material'] == material + 1


async def meet_at_market(a, b):
    # A line blocks another solo cast within 40 units. Travel together
    # once both players have received their first-catch rewards.
    if math.hypot(a.x-b.x, a.y-b.y) <= 40:
        await license_angler(a)
        await license_angler(b)
    else:
        await asyncio.gather(license_angler(a), license_angler(b))
    await asyncio.gather(physical_ferry(a, DOCK), physical_ferry(b, DOCK))
    assert math.hypot(a.x-b.x, a.y-b.y) <= 40


async def trade(p, op, **args):
    return await rpc(p, op, 'trade_state', **args)


async def exchange(a, b):
    # A real two-sided exchange, including both fish and fungible resources.
    await solo(b)
    market = await b.market_page()
    count = b.latest['inventory']['count']
    await b.act('sell', revision=market['revision'], index=0)
    await b.until(lambda: b.latest['inventory']['count'] == count - 1)
    ai, ap, ae = await account(a)
    bi, bp, be = await account(b)
    assert ai['material'] >= 1 and bi['cash'] >= 1
    ac = await rpc(a, 'trade_creel', 'trade_creel', page=0)
    bc = await rpc(b, 'trade_creel', 'trade_creel', page=0)
    assert ac['items'] and bc['items']
    session = (await trade(a, 'trade_invite', target=b.id))['session']
    tid = session['id']
    await b.until(lambda: (b.latest.get('trade_state', {}).get('session') or {}).get('id') == tid)
    # The sender cannot accept their own invitation.
    assert not (await trade(a, 'trade_answer', target=b.id, trade=tid, revision=1, accept=True))['session']['accepted']
    assert (await trade(b, 'trade_answer', target=a.id, trade=tid, revision=1, accept=True))['session']['revision'] == 2
    assert (await trade(a, 'trade_offer', target=b.id, trade=tid, revision=2, coins=0, materials=1,
                        fish={'revision': ac['revision'], 'index': 0}))['session']['revision'] == 3
    assert (await trade(b, 'trade_offer', target=a.id, trade=tid, revision=3, coins=1, materials=0,
                        fish={'revision': bc['revision'], 'index': 0}))['session']['revision'] == 4
    assert (await trade(a, 'trade_confirm', target=b.id, trade=tid, revision=4))['session']['confirmed'] == [True, False]
    assert (await account(a))[0] == ai
    # Changing the offer invalidates both confirmations.
    edit = await trade(b, 'trade_offer', target=a.id, trade=tid, revision=4, coins=2, materials=0,
                       fish={'revision': bc['revision'], 'index': 0})
    assert edit['session']['revision'] == 5 and edit['session']['confirmed'] == [False, False]
    assert (await trade(a, 'trade_confirm', target=b.id, trade=tid, revision=4))['session']['confirmed'] == [False, False]
    assert (await trade(a, 'trade_confirm', target=b.id, trade=tid, revision=5))['session']['confirmed'] == [True, False]
    assert (await trade(b, 'trade_confirm', target=a.id, trade=tid, revision=5))['session'] is None
    expected_a = (ai['cash']+2, ai['material']-1, ai['count'], bc['items'][0])
    expected_b = (bi['cash']-2, bi['material']+1, bi['count'], ac['items'][0])
    for p, expected, progression, ecology in [(a,expected_a,ap,ae),(b,expected_b,bp,be)]:
        inv, record, eco = await account(p)
        assert (inv['cash'],inv['material'],inv['count'],inv['fish']) == expected
        assert record == progression and eco == ecology
    # A replay is a new request with an old settlement identity.
    assert (await trade(b, 'trade_confirm', target=a.id, trade=tid, revision=5))['session'] is None
    assert (await account(a))[0]['cash'] == expected_a[0]
    assert (await account(b))[0]['cash'] == expected_b[0]
    print('Trade: actual fish and resources exchanged once; stale consent and duplicate settlement rejected.', flush=True)


async def form_party(a,b):
    party = await rpc(a,'party_create','party_state')
    assert party['party'] and party['revision'] == 1
    await rpc(a,'party_invite','party_state',party=party['party'],revision=1,target=b.id)
    await b.until(lambda: b.latest.get('party_state',{}).get('incoming') is not None)
    invite = b.latest['party_state']['incoming']
    joined = await rpc(b,'party_answer','party_state',party=party['party'],nonce=invite['nonce'],accept=True)
    assert joined['revision'] == 2 and len(joined['members']) == 2
    await a.until(lambda: a.latest.get('party_state',{}).get('revision') == 2)
    return joined['party'], joined['self_seat']


async def interrupted_trade(a,b,url,players,party,seat):
    before_a = await account(a)
    before_b = await account(b)
    session = (await trade(a,'trade_invite',target=b.id))['session']
    tid = session['id']
    await b.until(lambda: (b.latest.get('trade_state',{}).get('session') or {}).get('id') == tid)
    assert (await trade(b,'trade_answer',target=a.id,trade=tid,revision=1,accept=True))['session']['accepted']
    assert (await trade(a,'trade_offer',target=b.id,trade=tid,revision=2,coins=1,materials=0,fish=None))['session']['revision'] == 3
    assert (await trade(a,'trade_confirm',target=b.id,trade=tid,revision=3))['session']['confirmed'] == [True,False]
    token = b.latest['token']['token']
    await b.close()
    players.remove(b)
    await a.until(lambda: a.latest['trade_state']['session'] is None)
    await a.until(lambda: [seat,None] in a.latest['party_state']['members'])
    b = await Angler.open(url,token)
    players.append(b)
    await b.until(lambda: b.latest.get('party_state',{}).get('party') == party)
    assert b.latest['party_state']['revision'] == 2 and b.latest['party_state']['self_seat'] == seat
    await a.until(lambda: [seat,b.id] in a.latest['party_state']['members'])
    assert await account(a) == before_a
    assert await account(b) == before_b
    await physical_ferry(b,DOCK)
    assert (await trade(b,'trade_confirm',target=a.id,trade=tid,revision=3))['session'] is None
    assert await account(a) == before_a
    assert await account(b) == before_b
    print('Reconnect: party seat restored, uncommitted trade cancelled, both wallets unchanged.',flush=True)
    return b


async def private_catch(a,b,party):
    for p in (a,b):
        p.latest.pop('fight',None)
    await a.act('cast_access',mode='private')
    await a.until(lambda: a.latest.get('fight',{}).get('access') == 'private')
    line = await rpc(b,'inspect_line','line_access',target=a.id)
    assert line['mode'] == 'private' and line['role'] == 2
    await b.act('join_access',target=a.id,line=line['line'],role=2)
    await a.until(lambda: len(a.latest['fight']['members']) == 2)
    await b.until(lambda: any(m[0] == b.id and m[1] == 2 for m in b.latest.get('fight',{}).get('members',[])))
    await fish([a,b],a)
    assert a.latest['payout']['winner'] == a.id
    assert b.latest['payout']['xp'] > 0
    assert a.latest['party_state']['party'] == party
    print('Private party line: restored member admitted as helper; qualified owner/crew payouts.',flush=True)


def duel_log(kind,seed):
    if kind == 0:
        return [[next(t for t in range(8,72) if (seed+3*t)%64==32),0]]
    if kind == 2:
        return [[28+i,seed//(9**i)%9] for i in range(3)]
    if kind == 3:
        return [[8+i*2,c] for i,c in enumerate(flow_solution(seed))]
    assert kind == 4
    return rhythm_targets(seed)


async def duel(a,b):
    before = [await account(p) for p in (a,b)]
    for p in (a,b):
        for event in ('fight','duel_result','payout'):
            p.latest.pop(event,None)
    offer = (await rpc(a,'duel_invite','duel_board',target=b.id))['offer']
    assert offer['to'] == b.id
    nonce = offer['nonce']
    assert (await rpc(a,'duel_answer','duel_board',target=b.id,nonce=nonce,accept=True))['offer']['nonce'] == nonce
    assert (await rpc(b,'duel_answer','duel_board',target=a.id,nonce=nonce+1,accept=True))['offer']['nonce'] == nonce
    assert not any('fight' in p.latest for p in (a,b))
    await rpc(b,'duel_answer','duel_board',target=a.id,nonce=nonce,accept=True)
    await asyncio.gather(*(p.until(lambda: p.latest.get('fight',{}).get('duel')) for p in (a,b)))
    last = None
    for kind in (0,2,3,4):
        await a.until(lambda: a.latest['fight']['round'] != last)
        f = a.latest['fight']
        assert f['kind'] == kind and f['duel']
        last = f['round']
        log = duel_log(kind,f['seed'])
        async def submit(p):
            await p.until(lambda: p.latest['fight']['round'] == last)
            await p.until(lambda: p.tick >= f['start']+log[-1][0])
            await p.act('check',round=last,log=log)
            await p.act('check',round=last,log=log)
        await asyncio.gather(submit(a),submit(b))
    for i,p in enumerate((a,b)):
        await p.until(lambda: 'duel_result' in p.latest)
        result = p.latest['duel_result']
        assert result['completed'] and result['outcome']=='draw' and result['score']==result['opponent_score']
        assert result['record'][:4] == [0,0,1,0]
        assert 'payout' not in p.latest
        assert await account(p) == before[i]
    print('Consensual duel: all four real check types, duplicate checks ignored, no economy or XP rewards.',flush=True)


async def main(url):
    players=[]
    try:
        a=await Angler.open(url)
        players.append(a)
        b=await Angler.open(url)
        players.append(b)
        assert all(p.latest['inventory']['cash']==0 for p in players)
        await meet_at_market(a, b)
        print('Both anglers completed First Fish and met at the market.', flush=True)
        party,seat=await form_party(a,b)
        await exchange(a,b)
        b=await interrupted_trade(a,b,url,players,party,seat)
        await private_catch(a,b,party)
        await duel(a,b)
        print('Live multiplayer acceptance passed.',flush=True)
    finally:
        await asyncio.gather(*(p.close() for p in players),return_exceptions=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url')
    asyncio.run(main(parser.parse_args().url))
