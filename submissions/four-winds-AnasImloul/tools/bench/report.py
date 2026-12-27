"""Rebuild a local benchmark report from the saved runs."""
from collections import defaultdict
import csv
import json
from pathlib import Path
import re
from statistics import median
import sys


def save(path, records):
    with path.open('w', newline='') as f:
        if records:
            writer = csv.DictWriter(f, fieldnames=records[0])
            writer.writeheader()
            writer.writerows(records)


def traces(folder, log, workers):
    checkpoints = [tuple(map(int, row)) for row in re.findall(r'trace-save (\d+) (\d+) (\d+)', log)]
    ticks = defaultdict(list)
    for worker in range(workers):
        with (folder / f'worker-{worker}.csv').open() as stream:
            for row in csv.DictReader(stream):
                sample = {k: int(v) for k, v in row.items()}
                ticks[sample['tick']].append(dict(worker=worker, **sample))
    if not ticks or any(len(rows) != workers for rows in ticks.values()) or len(ticks) >= 36000:
        raise ValueError(f'Incomplete tick traces in {folder}')
    # Keep every worker on a slow tick, including the ones that finished early.
    events, delays, concurrent = [], [], []
    worst = max((max(rows, key=lambda x: x['done']) for rows in ticks.values()), key=lambda x: x['done'])
    for tick, rows in sorted(ticks.items()):
        end = max(row['done'] for row in rows)
        due = rows[0]['due']
        overlap = any(start < due + end and finish > due for start, finish, _ in checkpoints)
        if overlap:
            concurrent.append(end)
        if end < 40000 and tick != worst['tick']:
            continue
        delay = dict(tick=tick, worst_worker=max(rows, key=lambda x: x['done'])['worker'],
                     over_budget=sum(r['done'] > 50000 for r in rows), checkpoint=int(overlap))
        for field in ('wake', 'a', 'receive', 'simulation', 'wait_a', 'leader', 'wait_b', 'c', 'view', 'send', 'spin', 'done'):
            peak = max(rows, key=lambda r: r[field])
            delay[field + '_ms'] = peak[field] / 1000
            if field in ('wake', 'a', 'c'):
                delay[field + '_worker'] = peak['worker']
            if field in ('a', 'c'):
                delay['cpu_' + field + '_ms'] = peak['cpu_' + field] / 1000
        delays.append(delay)
        for row in rows:
            events.append(dict(**row, checkpoint=int(overlap)))
    save(folder / 'slow.csv', events)
    save(folder / 'peaks.csv', delays)
    host = list(csv.DictReader((folder / 'host.csv').read_text().splitlines()))
    cpu = sum(row['cpu_a'] + row['cpu_c'] for rows in ticks.values() for row in rows)
    return dict(worst_tick=worst['tick'], worst_worker=worst['worker'], worst_ms=worst['done']/1000,
                slow_ticks=len({r['tick'] for r in events if r['done'] > 50000}),
                save_ticks=len(concurrent), slow_with_save=sum(v > 50000 for v in concurrent),
                max_save_tick_ms=max(concurrent, default=0)/1000,
                cpu_ac_cores=round(cpu / (max(ticks) - min(ticks) + 1) / 50000, 3),
                max_oversleep_ms=max(float(r['oversleep_ms']) for r in host),
                checkpoints=len(checkpoints), max_save_ms=max((b-a for a,b,_ in checkpoints), default=0)/1000)


def read(folder):
    run = json.loads((folder / 'run.json').read_text())
    data = json.loads((folder / 'bot.json').read_text())
    step = data['steps'][0]
    c = step['counters']
    log = (folder / 'server.log').read_text()
    workers = int(re.search(r'(\d+) workers', log)[1])
    windows = re.findall(r'done ([\d.]+)ms \| late (\d+) skipped (\d+).*tx drops (\d+)', log)
    clients = folder / 'clients.log'
    extra = json.loads(clients.read_text()) if clients.exists() else {}
    pos = (c['vis_near'] + c['vis_far']/4) * 1_000_000 / max(1, c['tick_slots'])
    row = dict(run=folder.name, scenario=run['scenario'], version=run['label'], workers=workers,
               verdict=step['verdict'], bps=data['bytes_per_player_s'], hold_bps=step['bytes_per_player_s'],
               tick95=step['tick_p95'], tick99=step['tick_p99'], input95=step['input_p95'], input99=step['input_p99'],
               near=c['vis_near'], far=c['vis_far'], density=round(pos, 2), positions=c['pos_checks'],
               chasers=c['chase_n'], visibility=step['visibility'], missed=c['missed_ticks'], drops=step['drops'],
               max_window_ms=max(float(w[0]) for w in windows), late=sum(int(w[1]) for w in windows),
               skipped=sum(int(w[2]) for w in windows), tx_drops=sum(int(w[3]) for w in windows),
               **{k: extra.get(k, 0) for k in ('joins','profiles','uses','results','issued','redeemed','denied')})
    if run['trace']:
        row.update(traces(folder, log, workers))
    flags = []
    if not data['valid'] or data['void'] or not data['odds_pass'] or step['verdict'] != 'pass':
        flags.append('bot failure')
    if row['max_window_ms'] > 50 or row['late'] or row['skipped'] or row['missed'] or row.get('slow_ticks'):
        flags.append('stall')
    if row['drops'] or row['tx_drops']:
        flags.append('drops')
    if run['scenario'] != 'game' and 'loaded 0 profiles from' not in log:
        flags.append('unconfirmed persistence')
    if 'saving profile partition' in log:
        flags.append('save error')
    if run['scenario'] in ('saves', 'recovery', 'reduced'):
        if 'checkpointed ' not in log:
            flags.append('no checkpoint recorded')
        expected = 0 if run['legacy'] or run['scenario'] == 'saves' else 64
        if row['joins'] != 64 or row['profiles'] < 64 or row['uses'] != 2304 or row['results'] != 2304:
            flags.append('client workload')
        if row['issued'] != expected or row['redeemed'] != expected or row['denied']:
            flags.append('recovery count')
    row['flags'] = ', '.join(flags)
    return row


def timeline(folder, results):
    events = []
    for result in results:
        ticks = defaultdict(list)
        with (folder / result['run'] / 'slow.csv').open() as stream:
            for row in csv.DictReader(stream):
                ticks[int(row['tick'])].append({k: int(v) for k,v in row.items()})
        for tick, rows in ticks.items():
            events.append(dict(run=result['run'], tick=tick, rows=rows, max=max(r['done'] for r in rows)))
    events.sort(key=lambda e: -e['max'])
    html = Path(__file__).with_name('timeline.html').read_text()
    (folder / 'timeline.html').write_text(html.replace('__EVENTS__', json.dumps(events).replace('<', r'\u003c')))


def summarize(folder):
    results = [read(f.parent) for f in sorted(folder.glob('*/run.json'))]
    if not results:
        raise ValueError(f'No runs in {folder}')
    groups = defaultdict(list)
    for r in results:
        groups[r['scenario'], r['version']].append(r)
    def span(rows, metric):
        values = [r[metric] for r in rows]
        return f'{median(values):g} [{min(values):g}, {max(values):g}]'
    kind = 'Diagnostic build' if 'worst_tick' in results[0] else 'Release comparison'
    lines = ['# Local Four Winds benchmark', '', kind, '',
             'Each cell shows the median and range. Rates are bytes per player per second. Timing is in milliseconds.',
             '', '| Scenario | Build | Runs | Whole run | Hold | Tick p99 | Input p95 | Density |',
             '|---|---|---:|---|---|---|---|---|']
    for (scenario, label), rows in sorted(groups.items()):
        cells = [scenario, label, str(len(rows))] + [span(rows, k) for k in ('bps','hold_bps','tick99','input95','density')]
        lines.append('| ' + ' | '.join(cells) + ' |')
        if label == 'candidate' and (scenario, 'baseline') in groups:
            base = groups[scenario, 'baseline']
            for row, other in zip(rows, base):
                if abs(row['density'] - other['density']) > 0.05 * other['density']:
                    row['flags'] = (row['flags'] + ', density differs by >5% from paired baseline').strip(', ')
    if any(version == 'baseline' for _, version in groups):
        lines += ['', '## Paired comparisons', '',
                  '| Scenario | Round | Whole-run change | Hold change | Density change |',
                  '|---|---:|---:|---:|---:|']
        for scenario, version in sorted(groups):
            if version != 'baseline':
                continue
            base, trial = groups[scenario, version], groups[scenario, 'candidate']
            for i, (before, after) in enumerate(zip(base, trial), 1):
                differences = [f"{(after[k]/before[k]-1)*100:+.1f}%" if before[k] else 'n/a'
                               for k in ('bps', 'hold_bps', 'density')]
                lines.append('| ' + ' | '.join([scenario, str(i)] + differences) + ' |')
    if 'worst_tick' in results[0]:
        timeline(folder, results)
        lines += ['', '## Tick traces', '', 'A slow tick has at least one worker over 50 ms.',
                  '', '| Run | Slow ticks | Slow during saves / all ticks during saves | Worst tick | Worst ms | Skipped |',
                  '|---|---:|---:|---:|---:|---:|']
        for r in results:
            lines.append(f"| {r['run']} | {r['slow_ticks']} | {r['slow_with_save']} / {r['save_ticks']} | {r['worst_tick']} | {r['worst_ms']} | {r['skipped']} |")
    lines += ['', '## Run flags', '']
    lines += [f"- {r['run']} · {r['flags']}" for r in results if r['flags']] or ['No flags.']
    save(folder / 'summary.csv', results)
    report = '\n'.join(lines) + '\n'
    (folder / 'report.md').write_text(report)
    print(report)
    return all(not any(problem in r['flags'] for problem in (
        'bot failure', 'client workload', 'recovery count', 'save error',
        'no checkpoint', 'unconfirmed persistence')) for r in results)


if __name__ == '__main__':
    if not summarize(Path(sys.argv[1])):
        raise SystemExit(2)
