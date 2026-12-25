"""Repeat the 1,000-bot recovery scenario at four worker counts in rotated order."""
import argparse
import json
import os
from pathlib import Path
import platform
import tempfile
from types import SimpleNamespace

import report
from run import BIN, HERE, ROOT, digest, run

ORDER = ((6, 8, 12, 10), (8, 10, 6, 12), (12, 6, 10, 8))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', type=Path, default=ROOT / 'target/release/mmo-server')
    args = parser.parse_args()
    folder = Path(tempfile.mkdtemp(prefix='fourwinds-workers-')).resolve()
    print(folder, flush=True)
    server = args.candidate.resolve()
    files = [server, BIN / 'tide-bot', BIN / 'tide-bridge', ROOT / 'terrain.txt',
             HERE / 'clients.mjs', HERE / 'run.py', ROOT / 'web/js/net/codec.js']
    opt = SimpleNamespace(legacy_baseline=False, trace=False, players=1000, seconds=90, seed=42, bot_seed=123)
    info = dict(options=vars(opt), order=ORDER, host=platform.platform(), cpus=os.cpu_count(),
                hashes={str(p): digest(p) for p in files})
    (folder / 'manifest.json').write_text(json.dumps(info, indent=2))
    for n, group in enumerate(ORDER, 1):
        for count in group:
            if any(digest(p) != info['hashes'][str(p)] for p in files):
                raise RuntimeError('A benchmark input changed during the sweep')
            opt.reduced_workers = count
            label = f'w{count:02}'
            case = folder / f'{n:02}-recovery-{label}'
            run(opt, 'reduced', label, server, case)
            result = report.read(case)
            print(result['workers'], result['tick99'], result['input95'], result['max_window_ms'], result['flags'], flush=True)
            if result['workers'] != count:
                raise RuntimeError(f'Unexpected worker count in {case}')
    if not report.summarize(folder):
        raise SystemExit(2)


if __name__ == '__main__':
    main()
