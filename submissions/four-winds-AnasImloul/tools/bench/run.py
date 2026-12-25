"""Loopback-only Four Winds benchmark. Run with --help for options."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BIN = ROOT.parents[1] / 'target/release'
SCENARIOS = ('game', 'idle', 'saves', 'recovery', 'reduced')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@contextlib.contextmanager
def process(cmd, env, log):
    with log.open('w') as stream:
        child = subprocess.Popen(cmd, cwd=ROOT, env=env, stdout=stream, stderr=subprocess.STDOUT,
                                 start_new_session=True)
        try:
            yield child
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(15)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
                    raise RuntimeError(f'Shutdown timed out, see {log}')


def run(opt, scenario, label, binary, folder):
    folder.mkdir()
    print(folder.name, flush=True)
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(('FOURWINDS_', 'WILDBOND_', 'METRICS_PORT', 'TIDE_'))}
    env.update(HOTSPOT_SEED=str(opt.seed), TIDE_SERVER='127.0.0.1:7500')
    active = scenario in ('saves', 'recovery', 'reduced')
    mode = 'saves' if scenario == 'saves' else 'recovery'
    server = [binary, '--bind', '127.0.0.1', '--port', '7500', '--ports', '16',
              '--terrain', 'terrain.txt']
    if scenario == 'reduced':
        server += ['--workers', str(opt.reduced_workers)]
    if opt.trace:
        env['FOURWINDS_TRACE_DIR'] = str(folder)
    bot = [BIN / 'tide-bot', '--port', '7500', '--seed', str(opt.seed), '--bot-seed', str(opt.bot_seed),
           '--terrain', 'terrain.txt', '--mode', 'hold', '--warmup', 'instant',
           '--count', str(opt.players), '--secs', str(opt.seconds), '--out', folder / 'bot.json']
    tuning = {f'FOURWINDS_{k.upper()}': str(v) for k, v in vars(opt).items()
              if k in ('rx', 'flush', 'segment', 'spatial', 'pin') and v is not None and label == 'candidate'}
    info = dict(tuning=tuning, scenario=scenario, label=label, server=list(map(str, server)), bot=list(map(str, bot)),
                trace=opt.trace, legacy=label == 'baseline' and opt.legacy_baseline, load=os.getloadavg())
    (folder / 'run.json').write_text(json.dumps(info, indent=2))
    with tempfile.TemporaryDirectory(prefix='island-') as saves, contextlib.ExitStack() as stack:
        if scenario != 'game':
            env['FOURWINDS_SAVE_DIR'] = saves
        def start(cmd, log):
            return stack.enter_context(process(cmd, env, folder / log))
        srv = stack.enter_context(process(server, {**env, **tuning}, folder / 'server.log'))
        if active:
            bridge = start([BIN / 'tide-bridge', '--listen', '127.0.0.1:8106', '--web', 'web', '--data', 'data'], 'bridge.log')
        time.sleep(2)
        log = (folder / 'server.log').read_text()
        if srv.poll() is not None or 'four winds on 127.0.0.1:7500' not in log or (active and bridge.poll() is not None):
            raise RuntimeError(f'Check startup logs in {folder}')
        if ('tick-trace enabled' in log) != opt.trace:
            raise RuntimeError('Trace builds require --trace and must run separately from comparisons')
        if active:
            clients = start(['node', HERE / 'clients.mjs', mode], 'clients.log')
        driver = start(bot, 'bot.log')
        until = time.monotonic() + opt.seconds + 60
        with (folder / 'host.csv').open('w') as host:
            host.write('elapsed_ms,load1,oversleep_ms\n')
            begin = time.monotonic()
            while driver.poll() is None:
                if srv.poll() is not None or (active and (bridge.poll() is not None or clients.poll() not in (0, None))):
                    raise RuntimeError(f'Process exited early, see {folder}')
                before = time.monotonic()
                if before > until:
                    raise RuntimeError(f'Timeout, see {folder}')
                time.sleep(0.05 if opt.trace else 1)
                now = time.monotonic()
                if opt.trace:
                    host.write(f'{(now-begin)*1000:.2f},{os.getloadavg()[0]},{(now-before)*1000-50:.2f}\n')
        if driver.returncode not in (0, 2) or not (folder / 'bot.json').is_file() or (active and clients.wait(10)):
            raise RuntimeError(f'Incomplete benchmark, see {folder}')
    if srv.returncode and (opt.trace or scenario != 'game' or srv.returncode != -signal.SIGTERM):
        raise RuntimeError(f'Unexpected server exit, see {folder}')
    print((folder / 'bot.log').read_text().splitlines()[-2], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', type=Path, default=ROOT / 'target/release/mmo-server')
    parser.add_argument('--baseline', type=Path)
    network = parser.add_argument_group('Candidate server overrides')
    network.add_argument('--rx', type=int, choices=(64, 256))
    network.add_argument('--flush', type=int, choices=(64, 128, 256), help='Flush threshold in KiB')
    network.add_argument('--segment', type=int, choices=(1395, 1400))
    network.add_argument('--spatial', type=int, choices=(0, 1))
    network.add_argument('--pin', type=int, choices=(0, 1))
    parser.add_argument('--legacy-baseline', action='store_true', help='Baseline ignores recovery frames (phase 6)')
    parser.add_argument('--trace', action='store_true', help='Separate diagnostic binary built with tick-trace')
    parser.add_argument('--scenarios', nargs='+', choices=SCENARIOS, default=list(SCENARIOS))
    parser.add_argument('--rounds', type=int, default=3)
    parser.add_argument('--players', type=int, default=1000)
    parser.add_argument('--seconds', type=int, default=90)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--bot-seed', type=int, default=123)
    parser.add_argument('--reduced-workers', type=int, default=max(1, min(16, os.cpu_count() or 4) // 2))
    opt = parser.parse_args()
    if opt.seed < 0 or opt.bot_seed < 0 or max(opt.seed, opt.bot_seed) >= 2**64:
        parser.error('Seeds must fit an unsigned 64-bit integer')
    if opt.trace and opt.seconds >= 1740:
        parser.error('Keep trace holds below 29 minutes to fit the trace buffer')
    if opt.trace and opt.baseline:
        parser.error('Trace one binary at a time')
    if opt.legacy_baseline and not opt.baseline:
        parser.error('--legacy-baseline requires --baseline')
    if len(opt.scenarios) != len(set(opt.scenarios)):
        parser.error('Choose each scenario once and use --rounds for repeats')
    if opt.players < 1 or opt.rounds < 1 or not 1 <= opt.reduced_workers <= 16 or opt.seconds < 1:
        parser.error('Invalid players, rounds, workers or duration')
    if set(opt.scenarios) & {'saves', 'recovery', 'reduced'} and opt.seconds < 90:
        parser.error('The two active client cycles require a 90 second hold')
    versions = [('candidate', opt.candidate.resolve())]
    if opt.baseline:
        versions.insert(0, ('baseline', opt.baseline.resolve()))
    folder = Path(tempfile.mkdtemp(prefix='fourwinds-bench-')).resolve()
    print(folder, flush=True)
    files = [b for _, b in versions] + [BIN / 'tide-bot', ROOT / 'terrain.txt', HERE / 'clients.mjs', HERE / 'run.py']
    if set(opt.scenarios) & {'saves', 'recovery', 'reduced'}:
        files += [BIN / 'tide-bridge', ROOT / 'web/js/net/codec.js']
    manifest = dict(options=vars(opt), host=platform.platform(), cpus=os.cpu_count(),
                    hashes={str(p): digest(p) for p in files})
    (folder / 'manifest.json').write_text(json.dumps(manifest, default=str, indent=2))
    for i in range(opt.rounds):
        for j, scenario in enumerate(opt.scenarios):
            for label, binary in (versions if (i+j)%2 == 0 else versions[::-1]):
                for path in files:
                    if digest(path) != manifest['hashes'][str(path)]:
                        raise RuntimeError(f'Benchmark input changed during benchmark: {path}')
                run(opt, scenario, label, binary, folder / f'{i+1:02}-{j+1}-{scenario}-{label}')
    sys.dont_write_bytecode = True
    import report
    if not report.summarize(folder):
        raise SystemExit(2)


if __name__ == '__main__':
    main()
