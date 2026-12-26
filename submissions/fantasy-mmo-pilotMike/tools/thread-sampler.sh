#!/usr/bin/env bash
# usage: tsamp.sh PID SECS  -> per-thread cpu%, runqueue-wait%, nonvoluntary ctx switches/s, sampled each second
P=$1; N=${2:-10}
declare -A r0 w0 n0 name
snap(){ for d in /proc/$P/task/*; do t=${d##*/}; read -r run wait slices < $d/schedstat 2>/dev/null || continue
  nv=$(awk '/^nonvoluntary_ctxt_switches/{print $2}' $d/status 2>/dev/null); echo "$t $(cat $d/comm) $run $wait $nv"; done; }
snap > /tmp/ts_prev.txt
for i in $(seq $N); do sleep 1; snap > /tmp/ts_cur.txt
  awk -v i=$i 'NR==FNR{pr[$1]=$3;pw[$1]=$4;pn[$1]=$5;next}
   ($1 in pr){dr=($3-pr[$1])/1e7; dw=($4-pw[$1])/1e7; dn=$5-pn[$1];
     key=$2; sub(/[0-9]+$/,"",key); cpu[key]+=dr; wt[key]+=dw; nv[key]+=dn; cnt[key]++; if($2=="fantasy-tick"){tc=dr;tw=dw;tn=dn}}
   END{printf "t=%d tick: cpu=%.0f%% runq_wait=%.0f%% nvcsw=%d | ",i,tc,tw,tn;
       for(k in cpu) if(cpu[k]>=20||wt[k]>=20) printf "%s[%d]: cpu=%.0f%% wait=%.0f%% nv=%d; ",k,cnt[k],cpu[k],wt[k],nv[k]; printf "\n"}' /tmp/ts_prev.txt /tmp/ts_cur.txt
  cp /tmp/ts_cur.txt /tmp/ts_prev.txt; done
