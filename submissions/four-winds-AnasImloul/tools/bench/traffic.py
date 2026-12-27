"""Compare UDP payload bytes for a fixed crowd with recovery clients in a separate area."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import tempfile
import time

from run import BIN, ROOT, HERE, digest, process
from report import save

MOVERS = ROOT / 'target/release/examples/traffic'


def trial(binary, directory, legacy):
    directory.mkdir()
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(('FOURWINDS_', 'WILDBOND_', 'METRICS_PORT', 'TIDE_'))}
    with tempfile.TemporaryDirectory(prefix='fixed-saves-') as tmp, contextlib.ExitStack() as stack:
        env.update(HOTSPOT_SEED='42', TIDE_SERVER='127.0.0.1:7500', FOURWINDS_SAVE_DIR=tmp, FOURWINDS_DEV='1')

        def launch(command, output):
            return stack.enter_context(process(command, env, directory / output))

        server = launch([binary, '--bind', '127.0.0.1', '--port', '7500', '--ports', '16',
                         '--workers', '12', '--terrain', 'none'], 'server.log')
        bridge = launch([BIN / 'tide-bridge', '--listen', '127.0.0.1:8106', '--web', 'web', '--data', 'data'], 'bridge.log')
        time.sleep(1)
        log = (directory / 'server.log').read_text()
        if server.poll() is not None or bridge.poll() is not None or 'four winds on 127.0.0.1:7500' not in log:
            raise RuntimeError(f'Check startup logs in {directory}')
        if 'tick-trace enabled' in log:
            raise RuntimeError('Use normal releases for bandwidth comparisons')
        driver = launch([MOVERS], 'traffic.json')
        time.sleep(7)
        if driver.poll() is not None:
            raise RuntimeError(f'Check traffic.json in {directory}')
        clients = launch(['node', HERE / 'clients.mjs', 'recovery', '--fixed'], 'clients.json')
        if driver.wait(60) or clients.wait(10):
            raise RuntimeError(f'Load failed in {directory}')
    if server.returncode or 'saving profile partition' in (directory / 'server.log').read_text():
        raise RuntimeError(f'Server failed in {directory}')
    traffic = json.loads((directory / 'traffic.json').read_text())
    extra = json.loads((directory / 'clients.json').read_text())
    expected = 0 if legacy else 64
    flags = []
    if traffic['ticks'] != traffic['expected'] or traffic['wrong'] or not traffic['state_records']:
        flags.append('route mismatch')
    if extra['results'] != 832 or extra['joins'] != 64 or extra['denied'] or extra['issued'] != expected or extra['redeemed'] != expected:
        flags.append('client workload')
    return dict(run=directory.name, **traffic, **extra, flags=', '.join(flags))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', required=True, type=Path)
    parser.add_argument('--candidate', default=ROOT / 'target/release/mmo-server', type=Path)
    parser.add_argument('--legacy-baseline', action='store_true', help='Phase 6 ignores recovery frames')
    parser.add_argument('--rounds', type=int, default=3)
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error('Choose at least one pair')
    output = Path(tempfile.mkdtemp(prefix='fourwinds-traffic-')).resolve()
    print(output, flush=True)
    builds = [('baseline', args.baseline.resolve()), ('candidate', args.candidate.resolve())]
    inputs = [b for _, b in builds] + [MOVERS, BIN / 'tide-bridge', HERE / 'clients.mjs', ROOT / 'web/js/net/codec.js']
    hashes = {str(f): digest(f) for f in inputs}
    (output / 'manifest.json').write_text(json.dumps(dict(options=vars(args), hashes=hashes), default=str, indent=2))
    results = []
    for i in range(args.rounds):
        for label, binary in builds[::1 if i % 2 == 0 else -1]:
            if any(digest(f) != hashes[str(f)] for f in inputs):
                raise RuntimeError('A benchmark input changed during the comparison')
            row = trial(binary, output / f'{i+1:02}-{label}', args.legacy_baseline and label == 'baseline')
            results.append(row)
            save(output / 'summary.csv', results)
            print(row, flush=True)
    if any(row['flags'] for row in results):
        raise SystemExit('Incomplete routes or client sessions. Inspect summary.csv before comparing.')


if __name__ == '__main__':
    main()
