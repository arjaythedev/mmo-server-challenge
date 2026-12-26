"""Exercise real game sessions against a local official bridge (pip install websockets)."""
import argparse
import asyncio
from collections import defaultdict
from pathlib import Path
import json
import struct
import math

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed


class Angler:
    def __init__(self, socket):
        self.socket = socket
        self.latest = {}
        self.tick = 0
        self.seq = 0
        self.id = None
        self.reader = asyncio.create_task(self.read())

    @classmethod
    async def open(cls, url, token=None):
        player = cls(await connect(url, proxy=None))
        await player.send(1, b'\x05Reeds')
        await player.until(lambda: player.id and hasattr(player, 'layer'))
        # The old transport may still be unwinding when a resume arrives.
        # Retry only on the explicit busy response, never as a fresh account.
        for _ in range(20):
            player.latest.pop('busy', None)
            await player.act('resume', token=token)
            await player.until(lambda: 'inventory' in player.latest or 'busy' in player.latest)
            if 'inventory' in player.latest:
                await player.until(lambda: 'token' in player.latest and 'progression' in player.latest)
                if token is not None:
                    assert player.latest['token']['token'] == token
                return player
            await asyncio.sleep(.25)
        await player.close()
        raise RuntimeError('Account remained online during reconnect')

    async def read(self):
        buf = bytearray()
        async for message in self.socket:
            buf.extend(message)
            while len(buf) >= 3:
                size, op = struct.unpack_from('<HB', buf)
                if len(buf) < size + 2:
                    break
                body = buf[3:size+2]
                del buf[:size+2]
                if op == 129:
                    self.id, self.tick, self.x, self.y = struct.unpack_from('<IIff', body)
                elif op == 135:
                    tick, move_seq, x, y, flags, layer = struct.unpack_from('<IIffBB', body)
                    if tick < self.tick:
                        continue
                    if tick > self.tick and self.id:
                        assert math.hypot(x-self.x,y-self.y) <= 5*(tick-self.tick)+0.05, 'Non-core movement detected'
                    self.mode = flags & 3
                    self.move_seq = move_seq
                    self.tick, self.x, self.y, self.layer = tick, x, y, layer
                elif op == 136:
                    self.latest['reject'] = tuple(body)
                elif op == 177:
                    event = json.loads(body)
                    self.latest[event['type']] = event

    async def until(self, predicate, timeout=12):
        async with asyncio.timeout(timeout):
            while not predicate():
                if self.reader.done():
                    await self.reader
                    raise RuntimeError('bridge closed')
                await asyncio.sleep(.02)

    async def send(self, op, body):
        await self.socket.send(struct.pack('<HB', len(body)+1, op) + body)

    async def act(self, op, **args):
        await self.send(176, json.dumps(dict(op=op, **args)).encode())

    async def market_page(self, page=0):
        request = self.latest.get('market_bag', {}).get('request', 0) + 1
        await self.act('market_bag', page=page, request=request)
        await self.until(lambda: self.latest.get('market_bag', {}).get('request') == request)
        return self.latest['market_bag']

    async def core(self, op, fmt, *args):
        self.seq += 1
        await self.send(op, struct.pack('<I'+fmt, self.seq, *args))

    async def walk(self, x, y):
        # The free surface is continuous. Travel straight to each waypoint,
        # then correct any overshoot after the server acknowledges the stop.
        for _ in range(5):
            dx, dy = x-self.x, y-self.y
            distance = math.hypot(dx, dy)
            if distance <= 5:
                return
            ux, uy = dx/distance, dy/distance
            await self.core(2, 'ff', ux, uy)
            await self.until(lambda: (x-self.x)*ux + (y-self.y)*uy <= 2.5, timeout=12+distance/100)
            await self.core(2, 'ff', 0., 0.)
            await self.until(lambda: self.move_seq == self.seq)
        assert math.hypot(x-self.x, y-self.y) <= 5, (x, y, self.x, self.y)

    async def close(self):
        await self.socket.close()
        try:
            await self.reader
        except ConnectionClosed:
            # The reference bridge closes UDP and TCP immediately on a close frame.
            pass

async def physical_ferry(player, goal):
    x,y,mode=goal
    assert player.layer==0
    await player.walk(x,y)
    await player.until(lambda: player.mode==mode)
    assert player.layer==0 and math.hypot(player.x-x,player.y-y)<=26

FLOW_TEMPLATES = [[5,11,0,1,2,3,7,6,10,11,15,14,13,12,8,9,5,4],[5,11,0,4,5,1,2,3,7,6,10,11,15,14,13,9,8,12],[6,11,0,4,8,12,13,14,15,11,7,6,10,9,5,1,2,3],[4,10,1,0,4,8,12,13,14,15,11,7,3,2,6,10,9,5],[4,9,2,3,7,11,15,14,10,6,5,1,0,4,8,12,13,9],[5,11,3,2,1,0,4,8,12,13,9,5,6,7,11,15,14,10],[4,9,3,7,11,15,14,10,6,5,9,13,12,8,4,0,1,2],[4,9,4,8,12,13,14,15,11,7,3,2,6,10,9,5,1,0],[5,10,6,5,9,13,12,8,4,0,1,2,3,7,11,10,14,15],[4,10,8,12,13,14,15,11,7,6,10,9,5,4,0,1,2,3],[4,9,11,15,14,13,12,8,4,5,9,10,6,7,3,2,1,0],[4,10,14,15,11,7,3,2,1,0,4,5,6,10,9,13,12,8]]
def flow_solution(seed):
    row = FLOW_TEMPLATES[seed % len(FLOW_TEMPLATES)]
    sym = (seed // len(FLOW_TEMPLATES)) % 8
    def transform(cell):
        x, y = cell % 4, cell // 4
        if sym & 4:
            x = 3 - x
        for _ in range(sym & 3):
            x, y = 3 - y, x
        return y * 4 + x
    return [transform(c) for c in row[2:]]


def rhythm_targets(seed):
    state = seed ^ 0x9e3779b9
    previous = 12
    result = []
    for i in range(4):
        state = (state * 1664525 + 1013904223) & 0xffffffff
        zone = (state >> 16) % 12
        if zone == previous:
            zone = (zone + 1 + state % 11) % 12
        result.append([26 + i * 26 + (state >> 24) % 5, zone])
        previous = zone
    return result


async def fish(crew, leader, boss=False):
    """Solve the same checks as a player, submitting promptly with a small delivery delay."""
    seen = set()
    kinds = set()
    phases = set()
    previous = None
    for p in crew:
        p.latest.pop('payout', None)
    while 'payout' not in crew[0].latest:
        await crew[0].until(lambda: 'payout' in crew[0].latest or crew[0].latest['fight']['round'] not in seen)
        if 'payout' in crew[0].latest:
            break
        f = crew[0].latest['fight']
        seen.add(f['round'])
        phases.add(f['phase'])
        assert f['kind'] in (0, 2, 3, 4)
        assert f['kind'] != previous
        previous = f['kind']
        kinds.add(previous)
        logs = []
        for p in crew:
            personal=p.latest['fight']
            if personal['round'] != f['round']:
                await p.until(lambda: p.latest['fight']['round']==f['round'])
                personal=p.latest['fight']
            combat=personal.get('combat')
            if combat:
                line=combat['line']
                attack=combat['attack']
                assert attack in ('steady','surge','dive','armor','lightning','siphon','rend','mend','dragon_crush','mirror','bulwark','storm_rend','abyssal_drag','final_cast')
                if attack in ('surge','siphon','dragon_crush'):
                    tactic='brace'
                elif attack in ('dive','lightning','rend','mirror','storm_rend','abyssal_drag'):
                    tactic='release'
                elif attack=='final_cast':
                    tactic='reel' if line['endurance']>=30 and line['tension']<=62 else 'release'
                else:
                    tactic='release' if line['endurance']<20 or line['tension']>=70 else None
                if tactic:
                    await p.act('tactic',round=f['round'],tactic=tactic)
                    await p.until(lambda: p.latest.get('combat_state',{}).get('round')==f['round'])
                    assert p.latest['combat_state']['combat']['line']['tactic']==tactic
            earliest = 5 if p is leader else 35
            if f['kind'] == 0:
                last = next(t for t in range(earliest, 115) if abs((f['seed'] + 3*t) % 64 - 32) < 3)
                log = [[last, 0]]
            elif f['kind'] == 2:
                start = max(earliest, 27)
                log = [[start+i, (f['seed'] // (9**i)) % 9] for i in range(3)]
            elif f['kind'] == 3:
                log = [[earliest+2*i, c] for i, c in enumerate(flow_solution(f['seed']))]
            else:
                log = [[t if p is leader else t+5, zone] for t, zone in rhythm_targets(f['seed'])]
            logs.append((p, log))
        async def deliver(p, log):
            delay = 2 if p is leader else 0
            await p.until(lambda: p.tick >= f['start'] + log[-1][0] + delay)
            await p.act('check', round=f['round'], log=log)
            await p.act('check', round=f['round'], log=log)
        await asyncio.gather(*(deliver(p, log) for p, log in logs))
    for p in crew:
        await p.until(lambda: 'payout' in p.latest)
    if boss:
        # The bag carries across catches; six rounds can straddle two bags.
        assert len(kinds) >= 3
        assert phases==set(range(5)), phases
        assert crew[0].latest['payout']['weight'] == 1_000_000


async def main(url):
    players = []
    try:
        for _ in range(7):
            players.append(await Angler.open(url))
        group,deep=players[:6],players[6]
        owner,helper,thief,*party=group
        assert all(p.latest['inventory']['boat'] for p in players)
        assert all(p.latest['progression']['record']['xp']==0 for p in players)
        await asyncio.gather(
            *(physical_ferry(p,(9712.5,7637.5,0)) for p in group),
            physical_ferry(deep,(9437.5,7712.5,0)),
        )
        for partner, invited in [(helper, True), (thief, False)]:
            owner.latest.pop('fight', None)
            await owner.act('cast')
            await owner.until(lambda: 'fight' in owner.latest)
            if invited:
                await owner.act('invite', target=partner.id)
                await partner.until(lambda: 'invite' in partner.latest)
            await partner.act('join', target=owner.id)
            await owner.until(lambda: len(owner.latest['fight']['members']) == 2)
            prior={p.id:p.latest['progression']['record']['xp'] for p in (owner,partner)}
            await fish([owner, partner], partner)
            for p in (owner,partner):
                gain=p.latest['payout']['xp']
                assert gain>0, 'Verified participant received no XP'
                await p.until(lambda: p.latest['progression']['record']['xp']==prior[p.id]+gain)
            expected = owner if invited else partner
            assert owner.latest['payout']['winner'] == expected.id
            assert expected.latest['inventory']['count'] == 1
            loser = partner if invited else owner
            assert loser.latest['payout']['cash'] > 0
        await owner.act('cast')
        for p in [helper, thief, *party[:2]]:
            p.latest.pop('invite', None)
            await owner.act('invite', target=p.id)
            await p.until(lambda: 'invite' in p.latest)
            await p.act('join', target=owner.id)
            await p.until(lambda: any(m[0] == p.id and m[1] == 2 for m in p.latest.get('fight', {}).get('members', [])))
        await party[-1].act('join', target=owner.id)
        await party[-1].until(lambda: 'no unreserved slot' in party[-1].latest.get('notice', {}).get('text', ''))
        await owner.until(lambda: len(owner.latest['fight']['members']) == 5)
        for p in [owner,helper,thief,*party[:2]]:
            p.latest.pop('ended', None)
        await owner.core(2, 'ff', 1., 0.)
        await asyncio.gather(*(p.until(lambda: 'ended' in p.latest) for p in [owner,helper,thief,*party[:2]]))
        await owner.core(2, 'ff', 0., 0.)
        await physical_ferry(owner,(9712.5,7637.5,0))
        print('Helper protected owner, faster thief won, full party defended, movement cancelled, duplicate checks paid once.', flush=True)
        # An interrupted owner encounter must not settle or reward either account.
        for p in (owner, helper):
            for event in ('fight', 'ended', 'payout', 'invite'):
                p.latest.pop(event, None)
        owner_record = dict(owner.latest['progression']['record'])
        helper_record = dict(helper.latest['progression']['record'])
        owner_count = owner.latest['inventory']['count']
        helper_count = helper.latest['inventory']['count']
        token = owner.latest['token']['token']
        await owner.act('cast')
        await owner.until(lambda: 'fight' in owner.latest)
        await owner.act('invite', target=helper.id)
        await helper.until(lambda: 'invite' in helper.latest)
        await helper.act('join', target=owner.id)
        await owner.until(lambda: len(owner.latest['fight']['members']) == 2)
        await owner.close()
        players.remove(owner)
        await helper.until(lambda: 'ended' in helper.latest)
        for event in ('inventory', 'progression'):
            helper.latest.pop(event, None)
        await helper.act('resume', token=None)
        await helper.until(lambda: 'inventory' in helper.latest and 'progression' in helper.latest)
        assert 'payout' not in helper.latest
        assert helper.latest['progression']['record'] == helper_record
        assert helper.latest['inventory']['count'] == helper_count
        restored_owner = await Angler.open(url, token)
        players.append(restored_owner)
        assert restored_owner.latest['token']['token'] == token
        assert restored_owner.latest['progression']['record'] == owner_record
        assert restored_owner.latest['inventory']['count'] == owner_count
        print('Owner disconnect cancelled the shared encounter without granting rewards; account restored.', flush=True)
        await deep.act('first_fish',turn_in=False)
        await deep.until(lambda: deep.latest['inventory']['quest']=='active')
        await physical_ferry(deep,(9787.5,8262.5,0))
        # The ferry is open before First Fish, but a fresh wallet cannot pay.
        assert deep.latest['inventory']['cash'] < deep.latest['inventory']['ferry_fare']
        await deep.act('travel',destination=4,order=deep.latest['inventory']['ferry_order'])
        await deep.until(lambda: '25-coin ferry fare' in deep.latest.get('notice',{}).get('text',''))
        assert deep.latest['inventory']['ferry_ticket'] is None
        await deep.walk(9812.5,8262.5)
        await deep.walk(9812.5,8287.5)
        await deep.core(4,'B',1)
        await deep.until(lambda: deep.latest.get('reject')==(4,16))
        deep.latest.pop('reject')
        assert deep.mode==1
        assert deep.layer==0
        await physical_ferry(deep,(9712.5,7637.5,0))
        await deep.act('cast')
        await deep.until(lambda: 'fight' in deep.latest)
        await fish([deep], deep)
        await deep.until(lambda: deep.latest['inventory']['quest']=='ready')
        assert deep.latest['inventory']['boat']
        await physical_ferry(deep,(9437.5,7712.5,0))
        await deep.act('first_fish',turn_in=True)
        await deep.until(lambda: deep.latest['inventory']['quest']=='complete')
        await physical_ferry(deep,(9712.5,7637.5,0))
        await deep.act('craft',part='blank')
        await deep.until(lambda: deep.latest['inventory']['finish'])
        await deep.until(lambda: deep.tick>=deep.latest['inventory']['finish'])
        await deep.act('claim')
        await deep.until(lambda: deep.latest['inventory']['deep'])
        while deep.latest['inventory']['cash']<25:
            if deep.latest['inventory']['count']==0:
                deep.latest.pop('fight',None)
                await deep.act('cast')
                await deep.until(lambda:'fight' in deep.latest)
                await fish([deep],deep)
            count=deep.latest['inventory']['count']
            market = await deep.market_page()
            await deep.act('sell', revision=market['revision'], index=0)
            await deep.until(lambda:deep.latest['inventory']['count']<count)
        cash=deep.latest['inventory']['cash']
        await physical_ferry(deep,(9787.5,8262.5,0))
        start=(deep.x,deep.y,deep.layer)
        order=deep.latest['inventory']['ferry_order']
        await deep.act('travel',destination=4,order=order)
        await deep.until(lambda: deep.latest['inventory']['ferry_ticket']==4)
        assert (deep.x,deep.y,deep.layer)==start, 'Ticket purchase must not teleport'
        assert deep.latest['inventory']['cash']==cash-25
        await deep.act('travel',destination=4,order=order)
        await asyncio.sleep(.3)
        assert deep.latest['inventory']['cash']==cash-25, 'Duplicate ticket charged twice'
        await deep.act('finish_travel',order=order+1,cancel=False)
        await asyncio.sleep(.3)
        assert deep.latest['inventory']['ferry_ticket']==4, 'Remote arrival accepted'
        await physical_ferry(deep,(5537.5,2312.5,3))
        await deep.act('finish_travel',order=order+1,cancel=False)
        await deep.until(lambda:deep.latest['inventory']['ferry_ticket'] is None)
        print('Physical ferry crossing, duplicate ticket and destination arrival verified.',flush=True)
        # Land and sea share the free surface. Diving still needs a dive cell.
        await deep.core(4, 'B', 2)
        await deep.until(lambda: deep.latest.get('reject')==(4,16))
        await deep.walk(5587.5,2312.5)
        await deep.walk(5587.5,2337.5)
        await deep.until(lambda:deep.layer==0 and deep.mode==1)
        # Clear the island's east coast before sailing north.
        await deep.walk(5712.5,2337.5)
        for target_y in [1837.5,1337.5,1050]:
            await deep.walk(5712.5,target_y)
        for target_x in [5212.5,4712.5,4212.5,3712.5,3212.5,2712.5,2212.5,1712.5,1212.5,1050]:
            await deep.walk(target_x,1050)
        await deep.core(4, 'B', 2)
        await deep.until(lambda: deep.layer == 2)
        deep.latest.pop('fight',None)
        await deep.act('cast')
        await deep.until(lambda: 'fight' in deep.latest)
        assert deep.latest['fight']['weight'] == 1_000_000
        before=deep.latest['progression']['record']['xp']
        await fish([deep], deep, boss=True)
        gain=deep.latest['payout']['xp']
        assert gain>=700
        assert deep.latest['payout']['abyssal_essence'] and deep.latest['payout']['new_schematics']
        await deep.until(lambda: deep.latest.get('relics',{}).get('record',[0,0])[:2]==[15,1])
        relic_record=list(deep.latest['relics']['record'])
        await deep.until(lambda: deep.latest['progression']['record']['xp']==before+gain)
        record=dict(deep.latest['progression']['record'])
        assert record['best']==1_000_000
        await deep.act('breakthrough',rank=2)
        await deep.until(lambda: 'Choose your next rank' in deep.latest.get('notice',{}).get('text',''))
        assert deep.latest['progression']['record']['rank']==0
        await deep.act('breakthrough',rank=1)
        await deep.until(lambda: deep.latest['progression']['record']['rank']==1)
        revision=deep.latest['progression']['record']['build_revision']
        await deep.act('set_build',revision=revision,attributes=[0,3,0,0,0])
        await deep.until(lambda: deep.latest['progression']['record']['build_revision']==revision+1)
        await deep.act('set_build',revision=revision,attributes=[3,0,0,0,0])
        await deep.until(lambda: 'Build changed' in deep.latest.get('notice',{}).get('text',''))
        assert deep.latest['progression']['record']['attributes']==[0,3,0,0,0]
        await deep.act('set_build',revision=revision+1,attributes=[0,0,0,0,0])
        await deep.until(lambda: 'Visit a village head or market' in deep.latest.get('notice',{}).get('text',''))
        record=dict(deep.latest['progression']['record'])
        assert record['xp']==before+gain
        token = deep.latest['token']['token']
        await deep.close()
        players.remove(deep)
        await asyncio.sleep(.25)
        restored = await Angler.open(url, token)
        players.append(restored)
        assert restored.latest['inventory']['fish'][0] == 1_000_000
        await restored.until(lambda: 'relics' in restored.latest)
        assert restored.latest['relics']['record']==relic_record
        assert restored.latest['progression']['record']==record
        assert restored.latest['inventory']['boat'] and restored.latest['inventory']['deep']
        balance=restored.latest['inventory']['cash']
        await physical_ferry(restored,(9712.5,7637.5,0))
        await restored.act('set_build',revision=record['build_revision'],attributes=[0,0,0,0,0])
        await restored.until(lambda: restored.latest['progression']['record']['build_revision']==record['build_revision']+1)
        assert restored.latest['progression']['record']['attributes']==[0,0,0,0,0]
        market = await restored.market_page()
        assert market['items'][0][0] == 1_000_000
        await restored.act('sell', revision=market['revision'], index=0)
        await restored.until(lambda: restored.latest['inventory']['cash'] == balance+10_000)
        remaining = restored.latest['inventory']['count']
        await restored.act('sell', revision=market['revision'], index=0)
        await restored.until(lambda: 'Creel changed' in restored.latest.get('notice', {}).get('text', ''))
        assert restored.latest['inventory']['count'] == remaining
        assert restored.latest['inventory']['cash'] == balance+10_000
        print('All five Leviathan phases landed, reconnect restored the trophy and cultivation record, relics preserved, sale credited exactly once.')
    finally:
        await asyncio.gather(*(p.close() for p in players), return_exceptions=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url', help='WebSocket URL of the local test bridge')
    asyncio.run(main(parser.parse_args().url))
