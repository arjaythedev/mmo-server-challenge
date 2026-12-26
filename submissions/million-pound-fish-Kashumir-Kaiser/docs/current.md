# Three fishing grounds and the adaptive server

## Play

Follow the compass to the village head and use **E** to accept your first fishing lesson. Cast from the pier with **Space**, then walk back to report. Walking into water launches a skiff. If you start far from town, stop your skiff in open water, contact Old Tern by radio and fish from the boat. Sailing onto a dry deck or beach puts you on foot. Landmarks and trees have no collision. The first catch and a rod blank upgrade unlock diving in marked waters.

On compact screens tap **Fleet guide** or **Report catch**. Other travel actions remain under **More**. In **Harbor company**, tap a name to highlight that angler or tap it again to clear. The selected portrait takes the first legal position after your own. Player labels avoid its final bounds, including its own name. If the local “You” tag would cover the portrait, it moves below the local angler when space permits. The local marker always remains. If the selected name would be clipped or covered, the client looks for the nearest clear label position. When none fits, the normal or fishing HUD keeps the name even if nobody is stacked. Remote names favor the selected angler, then active anglers and party members. A label stays visible while its box fits and no higher priority name needs the space. The three-name compact and eight-name desktop limits affect labels only. The stacked count includes only portraits that could not be placed.

Open **M** and choose **All grounds** to see all three platforms. **Track frenzy** uses the announced event center. The 200-unit ring can extend past the edges of a platform. Fishing inside the ring works in an ordinary skiff. **B** anchors within a 100 × 100 berth, letting you move around it and fish without drifting off it. **B** again casts off.

| Ground | Center | Visual guide |
| --- | --- | --- |
| Lantern Shoal | 1625, 4775 | Tiled pavilion with golden lanterns |
| Glasswater Station | 4625, 4775 | Blue glass dome and twin markers |
| Marlin Exchange | 7625, 4775 | Striped canopy and fish vane |

## World and protocol

The generator produces one 400 × 400 grid. The server build checks every physical bit against the material map. Surface travel remains on layer 0. Anchors use free layer 1 only on 48 cells. Layer 2 requires diving permission. Ground type and travel animation come from the position. TICK_END reports physical layer separately from the low two flag bits used by fishing and art. There is no client detection or scripted event seed.

With fewer than 2,152 players already online, new arrivals start on foot in Ternhaven. With fewer than 12 online, the server ranks 12 village arrival points by local population. It then draws from 535 eligible road cells, accounting for nearby anglers and recent use. These two sets cover 542 distinct cells. In a world filling from empty without departures, the first 12 arrivals and four complete passes through the road cells bring the population to 2,152. Allowing for launch jitter and all event positions, town arrivals start 7,042–9,263 units from Lantern Shoal, 4,281–6,802 from Glasswater Station and 2,149–5,031 from Marlin Exchange.

With 2,152 or more players already online, the server samples up to 16 points across the entire map. It draws each coordinate independently in `[0, 10000)` using `rng.below(10_000_000) as f32 / 1000.` and checks layer 0 access at that point. Every surface cell on this map qualifies, including the central islands and docks. Players start on foot on land and in a skiff on water. The active fishing ground imposes no distance limit.

The server minimizes four times the near count plus the far-only count, then the near count alone. With `TIDE_SPAWN_CLEAR_ROUTE=on`, remaining ties favor positions outside the route between grounds. The first equally ranked point wins and sampling stops when no better score is possible. The server uses the winning coordinates without jitter. If a custom map rejects all draws, the server falls back to town.

The same rule applies to everyone, including reconnects. The server counts occupied slots before the join, excluding pending handshakes and free slots. Moving players and the previous arrival count toward local density. Existing players stay in place. With 2,151 others online, the next arrival resumes the town road deck. Map-wide draws use a separate random stream and leave the ordinary shuffle, event path and rewards unchanged. The scheduler retains its separate 5,000-player threshold.

### Why 2,152 arrivals

The first 12 launches use the village squares. Four trips through the 535 eligible road tiles then bring a fresh world to 2,152 players. This gives the [expected background population](https://github.com/arjaythedev/mmo-server-challenge/blob/main/README.md#L31) of about 1,000 and another 1,000 arrivals a margin of 152. This is a live population rule. It reserves no seats for any group.

### Historical comparison on the 75-unit water grid

The table shows three seeds and three event centers at 19,000 stationary players. The earlier whole-map grid had 14,570 open-water sites. Each pair within 50 units counts four times over four ticks. Pairs farther than 50 and within 150 units count once. The last column averages each scene’s 99th percentile of per-player load. Lower values mean fewer visible neighbors at launch.

| Town limit | Offshore area | Mean weighted pairs | Mean p99 per player |
| ---: | --- | ---: | ---: |
| 5,000 | Previous regional sites | 861,740 | 512 |
| 2,500 | Whole map | 284,317 | 190 |
| 2,152 | Whole map | 246,013 | 155 |
| 2,000 | Whole map | 230,473 | 138 |

On that grid, lowering the limit to 2,000 saved another 6.3% of the weighted pairs at launch and used up the entire margin. The whole-map policy also increased travel time. At 2,152, about 2,801 of 16,848 offshore starts lay more than 6,200 units from the event center on average. At 100 units a second, those players need more than 59 seconds to come within 300 units of that center. The event can move before they arrive.

A separate movement simulation shows why launch savings fade. In each of the nine scenes, about 40% traveled to points uniformly distributed within 300 units of the event center, 40% followed one random waypoint, and 20% stayed still. All started together and traveled in straight lines at 100 units per second. At 59 seconds, 80.5% of chasers reached the 300-unit circle with world launches versus 90.2% with the regional policy. The center then moved 3,000 units and the chasers picked new target points. The weighted pair reduction fell to 4.2% after 30 more seconds and 0.5% after 40 seconds. Both groups had reached the new circle by then. Real join timing, churn and network delays will change these numbers.

### Current map-wide placement

At 19,000 stationary players and the same 2,152 town limit, ranking up to 16 random points reduced mean weighted pairs from 246,013 on the water grid to 229,196 (6.84%). Taking a single random point without scoring produced 292,248. In the movement model, the saving against the water grid fell to 0.09% at 59 seconds after the first relocation.

Run `cargo test --release -p tide-server compare_fleet_launch_density -- --ignored --nocapture` from the submission directory to reproduce the historical table and current stationary comparison. The test measures neighbor counts at launch. It does not simulate movement or measure server timing.

## Scheduling

The scheduler keeps a bitmap of occupied columns for each row. Spawn ranking and the pressure forecast visit occupied cells in the same order as a full scan. Movement passes a changed cell directly from the spatial index to the scheduler. A cell leaves the bitmap only when its last player departs.

With more than 5,000 players and `TIDE_CURRENT=on`, the scheduler uses the burst profile and sends inline on every tick. It stops any queue trial, keeps measuring six- and eight-worker performance and skips the geometry forecast even when diagnostics are on. Fanout, input timing, overruns and transport pressure continue to be measured. Returning to 5,000 clears stale geometry and resumes normal scheduling with the usual recovery period. Movement, visibility, fishing and network delivery run on every tick at every population.

Through 5,000 players, each relocation forces the burst profile for 700 ticks. During the first 699 of those ticks the scheduler can skip the geometry forecast. The final forced tick refreshes cell and ring history before the next decision. In this population range diagnostics keep the complete forecast.

The threshold profile starts up to eight Rayon workers. With TIDE_CURRENT=on the adaptive scheduler normally uses six, prepares on ticks 1196–1199 and escalates for at least 700 ticks after each relocation. A live surge can override the clock. Recovery requires eight quiet ticks. The planner computes lower and upper near-pair counts from actual occupied boxes. It refines at most 512 ambiguous heavy pairs per tick. Above 32 heavy cells, it visits heavy sources in cell ID order to keep that choice stable. It evaluates alerts after accumulating all neighboring contributions. For example, two approaching groups of 141 on opposite sides of a cell of 142 contribute 40,044 directed pairs each. Only their combined 80,088 crosses the 80,000 threshold. Membership checks continue independently. The four-tick forecast uses a 91-unit search radius. Two players can close 40 units in four ticks, with one extra unit for rounding. Cells four columns apart can be just over 75 units apart. The scan visits each cell pair once, skips the four unreachable diagonal corners and counts both directions. This forecast never changes who can see whom. The shared survey has a 128-window limit and always falls back on uncertainty.

The survey starts each port’s tie cursor at its index modulo four. For 16 first arrivals this gives four per phase after the initial full view. Among the least populated phases on a port, joins prefer the lightest far-only byte load before using the rotating tie order. Full surveys refresh the slot charge and closing a slot removes it. Assigned phases stay fixed. Only the age-four frame gets dense historical bounds. Shorter histories use a continuous-identity and motion check, then exact slot lookups where needed. At 22,000 players that changes the historical bounds pass from 88,000 visits to 22,000. Current publication, motion bounds, retirement and exceptional lookups still cost time.

The six-worker planner tries prefix handoffs on the four most expensive ports even when whole ports alone fail the balance gate. Each prefix flushes before the suffix starts. A second joined pass finishes any waiting suffix. A split must save more than 4% in the cost model. For eight workers the opposite-rank pairing supplies an incumbent. The lower bound also considers the cheapest possible triple. Mixed transports retain spatial scheduling. An eight-worker inline pass can use independent viewer ranges when the same phase has twice shown a slow last worker. Each qualifying observation requires at least 30 ms to finish and a gap of at least 2 ms and one eighth of the median. A balanced observation decays the count. For the next eight eligible visits the scheduler cuts the four most expensive ports by each viewer's recent cost for this phase. It keeps groups of at least 32 viewers, sorts by estimated cost and lets the next available worker claim the most expensive remaining range. Each worker flushes its own batch. A viewer occurs in one range and the joined tick barrier remains in force. The queued backend keeps exclusive port ownership.

In burst or recovery, a six-worker run can win against eight by more than 4% on the same phase. The comparison expires after 32 ticks and requires bytes, candidate counts, population and input event counts within one eighth of their larger values. An expired eight-worker sample is refreshed first. A phase missing a six-worker sample gets a staggered probe every 16 ticks while inline work is eligible. A new surge normally holds eight for four ticks. A missed deadline or a start delay of at least 1 ms suspends exploratory switches. During recovery the fastest comparable fresh inline sample wins, with eight as the cold default. Probes resume after four on-time ticks. Blocked output or input work above 5 ms keeps the guard active. A queued run never replaces an inline sample. These are tunable heuristics.

In the synthetic 700-tick run, the model assigns 31 ms to six workers and 37 ms to eight. The old policy chose eight on all ticks. The updated table chooses six on 614 ticks and eight on 86. These costs are inputs. Hardware timing and jitter still require measurement.

### Visibility in moving crowds

The incremental grid maintains a separate (cell, ID) sequence and inverse slot index. A stable 16-bucket publication pass interleaves the two bits of each 6.25-unit quarter coordinate within a 25-unit cell. It rechecks occupied multi-player cells on every update, even when no player crossed a base-cell boundary. The published order determines positions, IDs, wire rows, self exclusion and history alignment. Coordinates keep their full precision.

A full survey compares current positions with the previous full survey. Only the four-tick history needs a second aligned coordinate array. For shorter histories, a displacement bound can establish that everyone nearby now who survived since the previous survey was already within its 150-unit radius. A bit per current row and age marks surviving identities. A replaced slot cannot inherit its predecessor's visibility. A viewer without the bound still gets an exact lookup.

For eligible windows of at least three occupied cells averaging at most 32 players per cell, the survey processes contiguous groups of up to 64 players across cell boundaries. It masks out the viewer and any padding lanes. Dense individual cells still benefit from whole-cell bounds. The candidate telemetry now includes every row in a combined window, even one a cell bound would have ruled out. Compare delivered records and elapsed time across versions.

## Linux output

For quiet survey packets the ordinary scatter limit is 32 coalesced ranges. Workers track reuse separately for 1–8, 9–32, 33–128 and larger range counts, each split again at 24 ranges per frame. A cold cache still permits ordinary scatter within its range limit. Fewer than four successful preparations in 32 attempts bypasses shared preparation for the next 96 eligible views in that class. A new burst of probes lets adjacent views warm the two-hit cache. A single shared key can hold 53 source spans. A 105-row frame may need as many as 105 spans. Oversized snapshots have a separate grouped scatter path. Reliable work and queued delivery keep their existing acceptance rules.

Packet assembly reserves each STATE payload once. Fragmented masks copy selected 13-byte rows directly, while long spans use bulk copies. A partial mask or span continues in the next datagram. Each Linux send batch shares its first GSO stride among matching descriptors. Other strides use separate control storage. Each sending thread increments one cache-line-aligned packet counter and the reporter sums all lanes.

Through 5,000 players, with 16 ports, eight available workers and zero legacy asynchronous senders, TIDE_PORT_PIPELINE=on allows short trials after two fanouts of at least 39 ms. Trials compare against the four pre-trial phases and stop on a workload mismatch, transport failure, excessive waiting, loss of the whole-port plan or no elapsed-time gain. Output timing includes the drain. A four-tick success can extend up to 32 ticks. Inline is the initial path.

A trial starts only after a six-worker whole-port plan passes the balance gate and the FIFO backend activates. Rejection uses inline scheduling, records its timing and leaves the cooldown unchanged. For four elapsed ticks the rejection mask excludes phases that already failed. A subsequent viable phase can start immediately. Accepted starts freeze four inline baselines and set a 120-tick interval using wrapping elapsed time. Continuations preserve the start. At the end of a tick, any port that accepted fewer bytes than offered or reported loss stops the trial and restarts that interval. A short send or interruption that fully recovers can no longer reset the clock. Recovery still costs time. A wait over 1 ms, a fanout over 45 ms or a failure to beat the same phase's inline baseline still ends a trial. With diagnostics enabled, bit p of `recovered_mask` identifies a recovered port p. The same record reports `blocked`, `cooldown_start` and `fan_us`.

In a synthetic 700-tick burst with 40 ms fanout, four warmup phases and a 1,001 µs wait ending each trial, a recovered send every 1–119 ticks previously prevented all trials when interruptions began at tick zero. The updated model permits six starts at 4, 124, 244, 364, 484 and 604. A continuous shortfall prevents every start. Other eligibility checks still apply.

Two writers serve alternating ports. Producers serialize into 64 reusable blocks with 22,937,600 bytes of payload capacity plus metadata and descriptors. Publication transfers ownership of bytes. Each round-robin turn makes at most one nonblocking call with at most 40 datagrams. Only the accepted prefix advances. A GSO rejection switches that port to plain UDP. Transient errors allow four retries. Exhaustion counts the remaining datagrams of the failed message as transport loss. A failed reliable prefix fences off the dependent snapshot for that session. Other sessions can continue. The in-flight completion record holds the original session identity until retirement.

A producer waiting for a free block or the thread completing fanout can acquire an idle port and continue its FIFO. All paths use the same exclusive turn, front block and retry offset. The retirement count reaches zero only after the final references are released. No backend switch occurs while work remains. A thread stopped inside a critical section or system call can still delay completion. An unlimited stall cannot have a finite deadline guarantee.

TIDE_FANOUT_COUNTERS=1 enables sampled controller and service diagnostics. Inline and queued sends preserve partial sends and retry signals until the next sample, even when a later attempt completes the batch. Only completed bytes count toward acceptance. The service model projects the last four offered workloads at 78,125,000 and 250,000,000 bytes per tick. Each port maintains both debt estimates independently. The healthy model assigns one sixteenth of each budget to a port. On a final byte shortfall, loss or refusal the model caps that share at accepted bytes. It takes the worst debt over the current and next four ticks so a later idle phase cannot hide an earlier peak. A port receiving 1 MB per tick with no service for four ticks accumulates 4 MB even when both global models stay at zero. Four more identical ticks project 8 MB. These are virtual shortfalls, separate from the physical blocks and reliable resend queue. These hypothetical budgets exclude protocol overhead below UDP. Kernel acceptance, model debt and client release jitter are different measurements. The controller uses phase history and conservative thresholds. It does not guarantee a faster plan on a particular host.

### Burst handling

Before assigning sequences the sender retires ACKs and reserves body bytes. General traffic has a 512 KiB limit. Server-generated INFO and LEAVE frames can take the total to 768 KiB by drawing the excess over 512 KiB from a 256 MiB shared reserve. Partial ACKs, queue clears and session destruction return credit. A session may be closed for exceeding its own backlog or for 100 ticks above the normal limit with a submitted sequence continuously awaiting ACK progress. The timer disarms when the oldest sequence reaches the submitted frontier. The server_wait counter records above-limit ticks with nothing left for the client to acknowledge. Shared allocation pressure defers work. Movement alone cannot extend the exception.

For a combined layout above 255 segments, pack whole due bodies oldest first into independent DATA datagrams with segment 0 of 1 and no unreliable tail. Use the last fully submitted snapshot stamp, initially zero. At world tick zero defer an oversized plan to avoid stamp collision. Commit retry timestamps and the contiguous submitted frontier on socket acceptance. Both inbound ACK paths clamp to that frontier. The sender keeps accepted data until acknowledged. A temporary failure can retry four times. After a terminal failure, unsent bodies remain due and the next snapshot uses fresh positions.

A representable snapshot follows its reliable prefix in a separate batch. Only acceptance of all its segments updates the stamp. At 26,774 rows the standalone greedy layout requires 256 segments. Count the missed snapshot and continue reliable transmission. At 26,773 rows it fits in 255. A delayed prior snapshot can still arrive after an auxiliary datagram and lose part of its previous tick at the receiver.

The reserve bounds logical excess body bytes. At 616,638 bytes per queue, each uses 92,350 bytes of credit. At most 2,906 such queues fit concurrently with an otherwise unused reserve. 22,000 would require 2,031,700,000 excess bytes. Queue metadata, retained slabs, completion records and temporary packing buffers also consume memory. If a prepared packet allocation fails, the sender streams through fixed worker storage. The impact on CPU and peak memory remains unmeasured.

### Mixed UDP batches and segmentation fallback

The inline sender submits independent descriptors together. A continuation must match the accepted offset of its own flight. A failed first descriptor can suppress the rest of that flight only. The cursor then resumes at the next ready destination. Consecutive auxiliary datagrams may share a syscall, with a fence before the current snapshot. The FIFO and inline paths recognize EINVAL, EMSGSIZE, EOPNOTSUPP and ENOPROTOOPT on multi-segment descriptors. Plain retries stop at the first terminal failure and charge widening padding once. For a 300-row snapshot the possible accepted prefixes are 0, 1,400, 2,800 and 4,021 bytes. A 1,400-byte prefix leaves two drops and 2,621 unserved bytes. Only a full prefix advances the snapshot stamp.

### Process memory during first visibility

The threshold profile uses the survey path. Temporary INFO indices and departed IDs are worker-local. Scratch above 32,768 elements per list is released. Identity history and exceptional near arrivals stay with each viewer. Every nonempty UDP survey writes LEAVE followed by INFO directly into funded whole-frame chunks of at most 1,300 bytes. Short transitions use a smaller allocation. A refused survey never appends partial data to the raw event vector. Raw event replacement reserves the new capacity while retaining the old charge. Clearing a retained vector preserves its charge. Ownership transfers move the reservation into the queue or shared slab. The sender frees large event vectors and releases oversized ring capacities after the final ACK. Copied and transferred slabs each own one lease for their backing capacity plus 40 bytes. Inline bodies between slices do not split that charge. Partial ACKs retain the lease until the final slice leaves the queue, including during a clear or disconnect.

At 22,000 viewers and 21,999 newly visible peers per viewer, the old row list and duplicate INFO storage alone required at least 18.03 GiB with eight-byte names or 25.24 GiB with sixteen-byte names. The replacement uses 272 or 408 chunks per viewer respectively. At 1,300 bytes of capacity per chunk that is 7.24 or 10.87 GiB of INFO payload capacity alone. These figures exclude queue metadata, worker scratch, staging, allocator overhead and other game state.

The existing 256 MiB excess allowance and 100-tick ACK guard still apply. A second process-wide counter covers reliable backing, ring capacities, temporary body lists, burst packet staging, survey scratch and a conservative allowance for exceptional arrivals. Admission reserves capacity before growth. Under pressure, already assigned sequences stay fixed. Unsequenced visibility stays in survey order behind the gameplay and announcement prefix. Newer snapshots wait for required reliable data. The sender keeps confirmed prefixes and counts memory refusals.

### Control updates under memory pressure

Before bulk visibility work, protect 128 bytes plus 8 KiB per live viewer and 2 MiB per worker inside the allowance. At 22,000 viewers with eight workers this withholds about 187.88 MiB. This is an admission policy. It does not allocate that many pages up front. The 19-byte HOTSPOT has fixed storage. Each UDP recipient can draw a share for queue entries, staging and packet construction. Unused credit returns on drop.

If the shared reservation fails, retire pending ACKs, refresh memory readings and retry once. A second refusal records a global fault. Keep processing surveys, including due departures. Small departure transitions can use up to half a control share if ordinary space runs out. A deferred HOTSPOT occupies a fixed slot at its original event offset. Previously queued sequences, WELCOME and earlier gameplay events precede the new announcement. New visibility bodies follow it. The backlog check includes queued bytes, waiting bodies, pending control and raw events.

WELCOME, the initial and periodic HOTSPOT, RESULT and REJECT request protected credit at emission and on retry. A viewer without a broadcast can claim up to 8 KiB. A reservation may combine ordinary and protected bytes. Admit earlier gameplay and controls first, then groups of at most 256 unsequenced bodies, halving a refused group until one body fits or must wait. Bulk queue growth leaves four spare entries for subsequent controls. A broadcast alone can reuse spare visibility descriptors.

For 12,960 arrivals with 16-byte names, a 32-byte descriptor and 42-byte ring entry, 335,008 ordinary bytes cover a 325,008-byte visibility allocation with 10,000 left. Reusing a spare descriptor avoids the second 7,904-byte table. Four initial entries plus a replacement of 245 entries require 10,458 bytes while both allocations are live. The remaining 458 bytes fit in the ticket. This arithmetic assumes an empty queue and warm scratch.

### Delayed gameplay and worker isolation

One world FIFO counts heap capacity and both sides of deque growth. New delayed inputs have a 48 MiB watermark within a 64 MiB limit. Completion rows may use the remaining space. A single recipient retains the existing 512 KiB backlog policy. A global admission refusal increments the delayed input diagnostic before changing gameplay state. If memory is exhausted, new input can still be refused. This budget covers the FIFO only.

USE reserves either raw space or a delayed row and evaluates once on the receipt tick. A deferred row keeps the encoded reply with the original balance. Retry processes rows in order after disconnects, checks slot, player and connection, and fences only later rows for that recipient. Worker commands retain their issuance ticks. Two queued command batches each carry at most 4,096 rows with an 8 MiB payload budget. The world uses nonblocking submission and retains a full batch for retry. While scheduling is paused, cleanup may spill one compact record per previously exposed player.

The worker publishes up to four queued chunks, each limited to 256 rows and 512 KiB of frame capacity. After reserving space for a chunk, the world drains up to eight per tick and routes frames and flags separately. Only the worker waits on publication. Persistent global saturation can still delay healthy sessions.

### Streaming when packet staging fails

One reusable 1,400-byte buffer per sending thread fits in the worker allowance. Synchronous nonblocking sends release the buffer before reuse. Send whole due bodies oldest first with the last completed snapshot stamp. Only accepted datagrams advance the reliable frontier. Stop at the first terminal failure. If the reliable prefix succeeds, emit the pre-counted snapshot with the actual world tick and one final TICK_END. Only completion of all snapshot segments updates the stamp. This fallback increases syscall count under sustained pressure. It cannot overcome a blocked socket or an insufficient link.

In the 4,320-arrival replay with 16-byte names, the old allocation was 512 + 122 × 1,500 + 81 × 32 = 186,104 bytes. With warm scratch and 108 KiB of ordinary headroom the old single-body fallback missed 43 modeled ticks. The loopback model delivered 80 reliable datagrams and 42 snapshot datagrams with a maximum size of 1,395 bytes. Only complete delivery included TICK_END across all 123 cuts. This checks layout and acceptance ordering. It does not measure server latency.

### Adaptive row order and receipts

The survey phase accounting pass records whether any active viewer still has two committed histories, including viewers on near-only ticks. With no such viewer the next adaptive publication orders each cell by Morton subcell and ID. A successful oversized view opens its second history at the end of the tick. The next publication puts ID parity first, before the first separate survey is due. A failed merge keeps both histories. A last-minute disconnect can keep the banded layout for one extra tick. Fixed split and fixed single-survey modes ignore this hint.

The short histories record a bounding box of current positions for identities missing at that age. A viewer outside that box expanded by 51 units has no new identity in its 50-unit near circle. With the existing motion certificate, a near-only scan then needs no prior membership reads. The slower exact path handles uncertain bounds, including arrivals at the radius. A retry still prevents combining two survey passes.

When inline local pooling is active and there are no asynchronous senders, a single reliable snapshot descriptor has one owner. Each worker reuses at most 64 empty receipt slots. Retirement drops the session, sequence storage and lease before returning a slot. Auxiliary packets, multi-descriptor trains and queued sends retain shared prefix tracking. Only packets accepted by the socket advance the reliable frontier.

Use `cargo test --release -p tide-server compare_adaptive_order_with_permanent_bands -- --ignored --nocapture` to compare the server's two ordering policies on a synthetic 19,000-player population. The test compares each viewer's selected IDs, arrivals, departures, near count and split state. It measures packing fragmentation without sending packets.

### Recovery after a missed survey

Each viewer keeps a reference to its last committed shared frame. A failed transition leaves the prior frame in place. The aligned four-tick index handles ordinary traffic. Older retries compare the pinned center and slot identities, including generation, against current positions. They reconcile exceptional near arrivals and suppress duplicate INFO for surviving players. The old frame is released after the last viewer advances or disconnects. A retained publication is charged once as it leaves the history ring. Look up occupied cells in the old center’s 151-unit window, then test the exact 150-unit circle. After five ticks, replace an old frame reference with sorted, funded (slot, ID, birth tick) records when these fit the viewer’s share of the frame. If credit is unavailable or copying costs more, keep the shared index.

In the independent 22,000-player lattice model (149 columns, spacing 66), 541,138 indexed candidates yield the same 433,494 memberships as an integer-offset reference. This excludes binary search and publication costs. Co-location still gives 484,000,000 candidate visits for a simultaneous retry. The model measures no latency.

Persistent exhaustion can still miss deadlines. A further announcement after a full minute of uninterrupted refusal needs room to fold the earlier control into the raw FIFO.

### Memory recovery

Linux samples RSS at startup and every 20 ticks. The effective ceiling is the smallest of 16 GiB, physical memory and visible finite cgroup v2 limits. The outside estimate is the positive part of RSS minus live tracked bytes. Keep its lifetime peak for diagnostics. For admission use the maximum of the last five valid samples at least one second apart. Withhold one eighth of the ceiling and bound additional room by the smaller of host availability and remaining cgroup memory after the guard. Apply reductions immediately. Increase by at most one thirty-second of the effective ceiling per valid sample. Missing required readings freeze increases. A forced retry within a second cannot advance the window. The initial allowance is 8 GiB.

The `udp_storage` log includes resident and peak RSS, outside peak, validity, room, guard, limit, live and peak tracked bytes, denials, protected bytes, global faults and deferred snapshots. Sudden changes in allocator retention, untracked state or kernel queues can still exhaust memory. Reserve sizes and recovery rates need host measurements.

`python3 tools/check-control-storage.py` models ordinary headroom of 0, 7, 8, 90 and 91 bytes with first-attempt success, retry success and deferred recovery. It checks ordering over loopback and slab lifetime across 1,298 middle lengths. In the 112 MiB Linux probe model with a 14 MiB guard, the second wave fit after 23 valid recovered samples. These are independent models and a standalone allocator probe. They do not establish server RSS, benchmark capacity or tick latency.

### Demand and interpretation

Every 100 ticks, `fanout_window` counts worker widths and routes and reports paired median and last finish times from the tick with the largest gap. The four entries of each workload array follow tick modulo four. Views, selected rows, coalesced ranges, shared cache attempts, successful preparations and bypasses include all workers. Build and packing times sample one rotating slot residue out of 64. Explicit flush durations are summed across workers. The overrun streak carries across windows.

`ack_clamps` counts cumulative ACKs beyond the published frontier. `accepted_retries` counts newly confirmed resends of outstanding reliable entries. `retry_last_clamp_matches` counts those resends whose sequence falls inside the most recently clamped interval on that session. Overlapping or replaced intervals, malformed ACKs and confirmation timing limit causal conclusions. Only confirmed sends advance the frontier.

At the fanout barrier the server reduces per-view costs by port and reports the survey phase. A held viewer with no plan contributes zero packets and one missed snapshot. The pressure stream records planned, attempted and accepted datagrams separately. A terminal failure counts as an attempt. The cumulative accepted total advances on sender confirmation, which can follow the originating tick for a queued batch. Near and due far-only rows, new and retransmitted body bytes, headers, padding, datagrams, pending bytes and unrepresentable demand are separate. Sampled per-session backing estimates count private buffers. Shared slab charges appear in the process ledger. They are unsuitable for measuring process RSS. The capacity record contains cumulative offered, accepted and lost counts and peak projected debt. An interval whose near-only floor exceeds 250,000,000 bytes emits `link_insufficient` with tick, viewers, active port mask and byte deficit. Per-port equal shares are warnings. Only the aggregate lower bound proves insufficient capacity.

### Local send timing

`cc -O2 -Wall -Wextra tools/udp-prefix-probe.c -o /tmp/udp-prefix-probe && /tmp/udp-prefix-probe` compares 64 connected UDP datagrams of 1,400 bytes on Linux loopback. The probe alternates trial order and validates receipt outside the timed section. An oversized descriptor forces a short return after 32 messages. Repairing it and sending the remaining 32 models immediate recovery.

Five runs of 10,000 measured batches per case produced the following median of the five per-run percentiles, in microseconds.

| Send path | p50 | p95 | p99 |
|---|---:|---:|---:|
| Full batch | 34.682 | 58.116 | 128.740 |
| Recovered prefix | 35.272 | 57.746 | 126.237 |

The paired p99 differences ranged from −2.503 to +1.552 µs. The direction varied across runs. This measures local syscall cost only. It gives no estimate of how long real congestion lasts, which route wins on the competition host or how the client experiences tick jitter.

## Worst-case checks

The independent Python packet model produced these counts per viewer. Each split shows independent reliable datagrams plus current snapshot segments. Departure assumes all original messages are still pending and due.

| New peers × name bytes | Combined entry | Split entry | Pending after departure | Split departure |
|---|---:|---:|---:|---:|
| 14,000 × 16 | 393 | 260 + 134 | 392,423 B | 307 + 1 |
| 21,999 × 8 | 482 | 272 + 210 | 440,646 B | 346 + 1 |
| 21,999 × 16 | 617 | 408 + 210 | 616,638 B | 482 + 1 |

- `python3 tools/verify-current.py` passed the layout, ACK cut, retry gap, reserve arithmetic and scheduler checks. In the 700-tick model with phase zero rejected, the old starts numbered zero. New starts occurred at ticks 5, 125, 245, 365, 485 and 605. All 16 starting and blocked phase pairs passed including wrap.
- `python3 tools/check-burst-wire.py` passed with 2,638 IPv4 loopback datagrams for the six layouts, including delayed and duplicate INFO and reversed snapshot segments. This uses an independent encoder and receiver model. The new Rust reference receiver and backend tests and the Lean changes await local execution.
- `sh tools/check-release.sh --client-only` passed 63 checks including the small-canvas selected portrait regression.

### Follow-up checks for the mixed-batch failure

`python3 tools/check-udp-isolation.py` exercises an independent scheduler with distinct IPv4 loopback destinations and a real oversized-send failure. The old first-entry gate lost all 63 independent updates. The revised model delivered each update exactly once across 896 combinations of 64 offsets, two limits and the descriptor cuts of 4,201- and 20,000-row snapshots. The same script checks 32 modeled offload fallback cases using real loopback datagram lengths.

The independent Python allocation probe uses 256 queues, each with 21,999 pending arrivals and departures. One four-wave run reached 178,172 KiB RSS and ended at 16,948 KiB. Returning half the simulated queues freed their logical capacity immediately while resident memory stayed near its peak. Allocator behavior varied between runs. These values describe the probe only. The Rust tests include injected descriptor cuts, partial ACKs, failed admission, final shared-owner release and an isolated `visibility_wave_rss` probe. Cargo execution and target-host RSS remain unverified.

### Capacity evidence

For n mutually near players the optimistic application floor in bytes per tick is n × (13 × (n − 1) + 30 × ceil((n − 1) / 105) + 21). It first exceeds 12.5 Gbit/s at 2,424 and 40 Gbit/s at 4,337. This assumes every pair needs a position every tick. A mixed workload has a different distance distribution.

| Players | All-near minimum bytes/tick | All-near minimum Gbit/s | Seeded five-minute hold |
|---:|---:|---:|---|
| 16,000 | 3,401,568,000 | 544.251 | Unmeasured |
| 20,000 | 5,314,760,000 | 850.362 | Unmeasured |
| 22,000 | 6,430,776,000 | 1,028.924 | Unmeasured |

No competition host or built server was available for these holds. Client p95/p99 jitter, input latency, visibility misses, disconnects, offered and accepted bytes, worst-port debt, peak memory and ENA allowance counters remain unknown at all three targets. The model and loopback results establish no official score.

## Reproduction and limits

- Run `python3 tools/map.py` to regenerate the surface and coast data. Run `python3 tools/verify-current.py` for the independent map, packet, port rotation, split permutation and pooled jitter checks.
- Run `sh tools/check-release.sh --client-only` for client checks. The radio regression covers 9,514 starter-site and quest-state combinations. The 350-peer scene checks label bounds and counts on five canvas sizes. Canvas assertions do not verify CSS in a real mobile browser.
- `sh tools/verify-core.sh` runs the model checks and compares the exact Rust decision tables included in the server with the output of `verified/Adaptive.lean`. The Lean definitions cover the 16 worker decisions, probe opportunity under eligibility, forecast cell bounds, capped service recurrence, alert invariance under permutations of the same incident weights, persistence of retry telemetry, cooldown stability across fully served windows and ordered resolution of packet prefixes. The comparison checks for drift when run. The runtime supplies the Boolean conditions and observations. The lemmas concern mathematical models under their hypotheses. They do not verify the Rust compiler, scheduler interleavings, trigonometric library or hardware.
- The all-near 22,000-person case requires at least 6,430,776,000 application bytes per tick even with established names. A fresh full roster can exceed the 255-segment limit. No performance claim for 22,000 connections follows from the layout.
- Measure p95 and p99 with the actual referee. The synthetic 81/111 ms comparison illustrates how reordering can raise jitter without raising total work. The map, worker thresholds and queue backend are candidates pending workload measurements.
