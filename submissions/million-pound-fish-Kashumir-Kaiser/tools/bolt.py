#!/usr/bin/env python3
"""Optional LLVM BOLT instrumentation and post-link A/B comparison.

Uses the actual server executable and unmodified load generator. This is a
development-only pipeline; it never changes the official build or bot.
Requires a compatible llvm-bolt installation, including its instrumentation
runtime and merge-fdata, plus binutils readelf.
"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import platform
import shlex
import shutil
import subprocess
import sys
import time

from profile_training import evidence, profile_records
from bench import DEFAULT, PROFILES, COMPETITION_FEATURES, digest, positive, runtime_setting
from build_matrix import build_env

ENTRY = Path(__file__).resolve().parents[1]
ROOT = ENTRY.parents[1]
BENCH = ENTRY / "tools/bench.py"

# Separate block layout, function layout, and hot/cold splitting so each
# can be compared rather than assuming the most aggressive choice wins.
LAYOUTS = {
    "blocks": ["-reorder-blocks=ext-tsp"],
    "functions": ["-reorder-blocks=ext-tsp", "-reorder-functions=cdsort"],
    "split": ["-reorder-blocks=ext-tsp", "-reorder-functions=cdsort",
              "-split-functions", "-split-all-cold", "-split-eh"],
}

def capture(cmd, env):
    return subprocess.check_output(list(map(str,cmd)), cwd=ENTRY, env=env, text=True).strip()

def run(cmd, env, log=None):
    cmd=list(map(str,cmd))
    print("+ "+shlex.join(cmd),flush=True)
    if log is None:
        subprocess.run(cmd,cwd=ENTRY,env=env,check=True)
    else:
        with log.open("w") as f:
            subprocess.run(cmd,cwd=ENTRY,env=env,stdout=f,stderr=subprocess.STDOUT,check=True)

def save(path,obj):
    path.write_text(json.dumps(obj,indent=2,default=str)+"\n")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bolt",default="llvm-bolt")
    p.add_argument("--merge-fdata",default="merge-fdata")
    p.add_argument("--readelf",default="readelf")
    p.add_argument("--input",type=Path,help="existing unstripped ELF with .rela.text")
    p.add_argument("--pgo-profile",type=Path,
                   help="optional matching LLVM profdata when building from source")
    p.add_argument("--target-cpu",default="native")
    p.add_argument("--lto",choices=["fat","thin","off"],default="fat")
    p.add_argument("--codegen-units",type=positive,default=1)
    p.add_argument("--opt-level",type=int,choices=[2,3],default=3)
    p.add_argument("--layouts",nargs="+",choices=LAYOUTS,default=["functions"])
    p.add_argument("--runtime-profile",choices=[x for x in PROFILES if x!="baseline"],default="threshold")
    p.add_argument("--features",default=None,help="Cargo features for a new linked baseline")
    p.add_argument("--train-warmup",choices=["instant","ramp"],default="instant")
    p.add_argument("--train-step-secs",type=positive,default=10)
    p.add_argument("--train-counters",choices=["0","1"],default="1")
    p.add_argument("--min-periods",type=int,default=0)
    p.add_argument("--min-records",type=int,default=0)
    p.add_argument("--setting",type=runtime_setting,action="append",default=[])
    p.add_argument("--train-count",type=positive,default=500)
    p.add_argument("--train-secs",type=positive,default=90)
    p.add_argument("--train-seeds",type=positive,nargs="+",default=[42,617])
    p.add_argument("--eval-count",type=positive,default=2000)
    p.add_argument("--eval-secs",type=positive,default=300)
    p.add_argument("--eval-seeds",type=positive,nargs="+",default=[84,9182])
    p.add_argument("--skip-eval",action="store_true")
    p.add_argument("--workers",type=positive)
    p.add_argument("--senders",type=int)
    p.add_argument("--bot-threads",type=positive)
    p.add_argument("--port",type=positive,default=7300)
    p.add_argument("--server-cpus")
    p.add_argument("--bot-cpus")
    for role in ("fan","io","send","sim","fish"):
        p.add_argument("--pin-"+role)
    p.add_argument("--bot",type=Path,default=ROOT/"target/release/tide-bot")
    p.add_argument("--terrain",type=Path,default=ENTRY/"terrain.txt")
    p.add_argument("--out",type=Path,default=ENTRY/"results/bolt"/
                   dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
    a=p.parse_args()
    if not sys.platform.startswith("linux") or platform.machine()!="x86_64":
        p.error("use the Linux x86_64 target or compatible host")
    if a.input and (a.pgo_profile or a.features is not None):
        p.error("--pgo-profile/--features are for a new build; --input is already linked")
    if not a.input and a.features is None:
        a.features=COMPETITION_FEATURES
    if min(a.min_periods, a.min_records) < 0 or (a.min_records and a.train_counters != "1"):
        p.error("invalid workload evidence requirements")
    if a.port>65520 or (a.senders is not None and a.senders<0) or a.eval_secs<300:
        p.error("invalid port, senders, or evaluation hold shorter than 300 seconds")
    if len(set(a.layouts))!=len(a.layouts):
        p.error("layouts must be unique")
    if (len(set(a.train_seeds))!=len(a.train_seeds) or len(set(a.eval_seeds))!=len(a.eval_seeds)
        or set(a.train_seeds)&set(a.eval_seeds)
        or any(s>=1<<64 for s in a.train_seeds+a.eval_seeds)):
        p.error("training and evaluation seeds must be unique, disjoint u64 values")
    for attr in ("bolt","merge_fdata","readelf"):
        path=shutil.which(getattr(a,attr))
        if not path:p.error(f"missing executable: {getattr(a,attr)}")
        setattr(a,attr,str(Path(path).resolve()))
    for attr in ("input","pgo_profile","bot","terrain"):
        path=getattr(a,attr)
        if path is not None:
            path=path.resolve()
            if not path.is_file():p.error(f"missing {attr}: {path}")
            setattr(a,attr,path)
    out=a.out.resolve()
    out.mkdir(parents=True,exist_ok=False)
    env=os.environ.copy()
    for name in ("TIDE_PGO_TRAIN","LLVM_PROFILE_FILE","LD_PRELOAD"):
        env.pop(name,None)
    manifest={"args":vars(a),"bolt":capture([a.bolt,"--version"],env),
              "source_commit":capture(["git","rev-parse","HEAD"],env),
              "source_status":capture(["git","status","--porcelain","--untracked-files=no","--","."],env),
              "bot_sha256":digest(a.bot),"terrain_sha256":digest(a.terrain),
              "runtime_settings":{**DEFAULT,**PROFILES[a.runtime_profile],**dict(a.setting)},
              "note":"Unscored post-link experiment; requires native validation.",
              "training_settings":{**DEFAULT,**PROFILES[a.runtime_profile],**dict(a.setting),
                                   "TIDE_FANOUT_COUNTERS":a.train_counters},
              "training":[],"builds":{}}
    save(out/"manifest.json",manifest)
    baseline=out/"baseline"/"tide-server"
    baseline.parent.mkdir()
    if a.input is not None:
        shutil.copy2(a.input,baseline)
    else:
        version=capture(["rustc","-vV"],env)
        host=next(line.split(": ",1)[1] for line in version.splitlines() if line.startswith("host: "))
        target=out/"target"
        benv,settings=build_env(env,target,(a.target_cpu,a.lto,a.codegen_units,a.opt_level),None)
        if a.pgo_profile is not None:
            benv["CARGO_ENCODED_RUSTFLAGS"]+="\x1f-C\x1fprofile-use="+str(a.pgo_profile)
            manifest["pgo_profile_sha256"]=digest(a.pgo_profile)
        manifest.update(rustc=version,compiler_settings=settings)
        save(out/"manifest.json",manifest)
        # Relocations only on the final server executable, no manifest or
        # source changes. Symbols must survive for BOLT's function mapping.
        cmd=["cargo","rustc","--release","--locked","--target",host,"-p","tide-server"]
        if a.features:cmd+=["--features",a.features]
        started=time.monotonic()
        run(cmd+["--","-C","link-arg=-Wl,--emit-relocs"],benv,out/"build.log")
        manifest["baseline_build_wall_seconds"]=time.monotonic()-started
        shutil.copy2(target/host/"release/tide-server",baseline)
    sections=capture([a.readelf,"-SW",baseline],env)
    (out/"baseline-sections.txt").write_text(sections+"\n")
    if ".rela.text" not in sections or ".symtab" not in sections:
        raise RuntimeError("BOLT input requires .rela.text and .symtab; do not strip the ELF")
    manifest["baseline_sha256"]=digest(baseline)
    save(out/"manifest.json",manifest)

    raw=out/"raw";raw.mkdir()
    instrumented=out/"instrumented"/"tide-server";instrumented.parent.mkdir()
    run([a.bolt,baseline,"-instrument",
         "-instrumentation-file="+str(raw/"profile.fdata"),
         "-instrumentation-file-append-pid","-o",instrumented],
        env,out/"instrument.log")
    manifest["instrumented_sha256"]=digest(instrumented)
    save(out/"manifest.json",manifest)
    common=[sys.executable,str(BENCH),"--bot",str(a.bot),"--terrain",str(a.terrain),
            "--port",str(a.port)]
    for field in ("workers","senders","bot_threads","server_cpus","bot_cpus",
                  "pin_fan","pin_io","pin_send","pin_sim","pin_fish"):
        v=getattr(a,field)
        if v is not None:common+=["--"+field.replace("_","-"),str(v)]
    settings=[arg for k,v in a.setting for arg in ("--setting",f"{k}={v}")]
    scene=dict(name="bolt",count=a.train_count,seconds=a.train_secs,warmup=a.train_warmup,
               weight=1,min_periods=a.min_periods,min_records_per_viewer=a.min_records)
    profiles=[]
    for seed in a.train_seeds:
        old=set(raw.iterdir())
        trial=out/"training"/str(seed)
        cmd=common+settings+["--setting",f"TIDE_FANOUT_COUNTERS={a.train_counters}",
             "--server",str(instrumented),"--profiles",a.runtime_profile,
             "--count",str(a.train_count),"--secs",str(a.train_secs),"--seeds",str(seed),
             "--warmup",a.train_warmup,"--step-secs",str(a.train_step_secs),
             "--normal-exit","--shutdown-timeout","60","--out",str(trial)]
        started=time.monotonic()
        print("+ "+shlex.join(cmd),flush=True)
        code=subprocess.run(cmd,cwd=ENTRY,env=env).returncode
        item=evidence(trial/f"{seed}-{a.runtime_profile}",scene,code)
        new=sorted(f for f in set(raw.iterdir())-old if f.is_file())
        item.update(seed=seed,wall_seconds=time.monotonic()-started,
                    baseline_sha256=manifest["baseline_sha256"],
                    instrumented_sha256=manifest["instrumented_sha256"],profiles=profile_records(new))
        if not new or any(f.stat().st_size==0 for f in new):
            item.update(accepted=False,profile_status="missing-or-empty")
        else:item["profile_status"]="present"
        manifest["training"].append(item)
        save(out/"manifest.json",manifest)
        if not item["accepted"]:
            raise RuntimeError(f"training seed {seed} rejected: {item['training_status']}; "
                               f"profile={item['profile_status']}")
        profiles.extend(new)
    merged=out/"merged.fdata"
    # merge-fdata writes the combined text profile to stdout.
    with merged.open("wb") as f, (out/"merge.log").open("wb") as err:
        subprocess.run([a.merge_fdata,*map(str,profiles)],cwd=ENTRY,env=env,
                       stdout=f,stderr=err,check=True)
    if not merged.stat().st_size:raise RuntimeError("empty merged BOLT profile")
    manifest["profile_sha256"]=digest(merged)
    if digest(baseline)!=manifest["baseline_sha256"]:
        raise RuntimeError("BOLT input changed after collecting its profile")
    save(out/"manifest.json",manifest)
    failed=False
    for layout in a.layouts:
        binary=out/layout/"tide-server";binary.parent.mkdir()
        started=time.monotonic()
        try:
            run([a.bolt,baseline,"-data="+str(merged),"-o",binary,
                 *LAYOUTS[layout],"-dyno-stats"],env,out/layout/"rewrite.log")
            manifest["builds"][layout]={"status":"built","sha256":digest(binary),
                                         "bytes":binary.stat().st_size,"binary":str(binary)}
        except (OSError,subprocess.CalledProcessError) as exc:
            manifest["builds"][layout]={"status":"rewrite-failed","error":str(exc)}
            failed=True
        manifest["builds"][layout]["wall_seconds"]=time.monotonic()-started
        save(out/"manifest.json",manifest)
    if not a.skip_eval:
        baseline_settings=[arg for k,v in a.setting for arg in ("--baseline-setting",f"{k}={v}")]
        # A/B each rewritten binary against exactly the original linked
        # baseline, with the same settings and independent seeds.
        for layout in a.layouts:
            item=manifest["builds"][layout]
            if item["status"]!="built":continue
            cmd=common+settings+baseline_settings+["--server",item["binary"],
                "--baseline-server",str(baseline),"--baseline-profile",a.runtime_profile,
                "--profiles",a.runtime_profile,"baseline","--count",str(a.eval_count),
                "--secs",str(a.eval_secs),"--seeds",*map(str,a.eval_seeds),
                "--out",str(out/"evaluation"/layout)]
            code=subprocess.run(cmd,cwd=ENTRY,env=env).returncode
            item["evaluation_exit"]=code
            failed|=code!=0
            save(out/"manifest.json",manifest)
    return int(failed)

if __name__=="__main__":
    sys.exit(main())
