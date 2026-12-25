"""Correlate per-worker timings with Mach thread state samples and long socket calls."""
import argparse
from bisect import bisect_left
from collections import Counter
import csv
from pathlib import Path
from statistics import median

from report import save


def samples(f):
    with f.open() as stream:
        return list(csv.DictReader(stream))


def analyze(folder):
    states = samples(folder / 'scheduler.csv')
    if not states or len(states) >= 65536:
        raise ValueError(f'Incomplete scheduler data in {folder}')
    starts = [int(s['start']) for s in states]
    gaps = [b-a for a,b in zip(starts, starts[1:])]

    def count(worker, start, end):
        subset = states[bisect_left(starts, start):bisect_left(starts, end)]
        counts = Counter(s[worker] for s in subset if int(s['end']) <= end)
        return dict(running=counts['1'], waiting=counts['3'], uninterruptible=counts['4'],
                    other=sum(counts.values())-counts['1']-counts['3']-counts['4'])

    events, calls = [], []
    for path in sorted(folder.glob('worker-*.csv')):
        idx = path.stem.split('-')[-1]
        worker = 'w' + idx
        ticks = [{k: int(v) for k,v in row.items()} for row in samples(path)]
        if starts[-1] < ticks[-1]['due'] - 100000:
            raise ValueError(f'Sampling ended before the final ticks in {folder}')
        deadlines = [row['due'] + row['wake'] for row in ticks]
        raw = samples(folder / f'calls-{idx}.csv')
        if len(raw) >= 32768:
            raise ValueError(f'Truncated socket trace in {folder}')
        for call in raw:
            start, end = int(call['start']), int(call['end'])
            index = bisect_left(deadlines, start+1)-1
            if index < 0:
                continue
            tick = ticks[index]
            entry = dict(tick=tick['tick'], worker=idx, call=call['call'], start=start, end=end,
                         wall=end-start, cpu=int(call['cpu']), done=tick['done'])
            calls.append(dict(**entry, **count(worker, start, end)))
        for i, row in enumerate(ticks):
            if row['done'] <= 50000 and row['wake'] < 10000:
                continue
            due = row['due']
            previous = ticks[i-1]['due'] + ticks[i-1]['done'] if i else due
            start = max(previous, due)
            wake_end = due + row['wake']
            events.append(dict(tick=row['tick'], worker=idx, done=row['done'], wake=row['wake'],
                               carryover=max(0, previous-due), wake_after_previous=max(0, wake_end-start),
                               **count(worker, start, wake_end)))
    if not any(row['w0'] in ('1', '3', '4') for row in states):
        raise ValueError(f'No usable thread states in {folder}')
    save(folder / 'wake.csv', sorted(events, key=lambda x: -x['wake_after_previous']))
    save(folder / 'network.csv', sorted(calls, key=lambda x: -x['wall']))
    slow = [c for c in calls if c['wall'] >= 5000]
    late = [c for c in events if c['wake_after_previous'] >= 10000]
    stats = dict(run=folder.name, samples=len(states), median_gap=median(gaps), max_gap=max(gaps),
                 late_wakes=len(late), calls_5ms=len(slow),
                 max_send=max((c['wall'] for c in calls if c['call']=='sendto'), default=0),
                 max_receive=max((c['wall'] for c in calls if c['call']=='recvfrom'), default=0))
    for group, rows in (('wake',late), ('socket',slow)):
        stats[group + '_with_wait'] = sum(bool(r['waiting'] or r['uninterruptible']) for r in rows)
        stats[group + '_running_only'] = sum(bool(r['running']) and not (r['waiting'] or r['uninterruptible'] or r['other']) for r in rows)
        stats[group + '_unsampled'] = sum(not (r['waiting'] or r['uninterruptible'] or r['running'] or r['other']) for r in rows)
        for state in ('running', 'waiting', 'uninterruptible', 'other'):
            stats[f'{group}_{state}'] = sum(r[state] for r in rows)
    return stats


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('folder', type=Path)
    folder = cli.parse_args().folder
    runs = [analyze(path.parent) for path in sorted(folder.glob('*/scheduler.csv'))]
    if not runs:
        cli.error('No scheduler traces found')
    save(folder / 'scheduling.csv', runs)
    for result in runs:
        print(result)
