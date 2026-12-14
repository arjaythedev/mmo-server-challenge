package obs

// phaseNames is indexed by Phase.
var phaseNames = [NumPhases]string{
	"inbound",
	"movement",
	"hotspot",
	"species",
	"snapshot",
	"reliable",
	"send",
	"send_pack",
}

// counterNames is indexed by Counter. Metric output appends "_total".
var counterNames = [NumCounters]string{
	"ticks",
	"late_ticks",
	"missed_ticks",
	"slow_ticks",
	"moves",
	"uses",
	"uses_rejected",
	"state_records",
	"state_frames",
	"info_frames",
	"leave_frames",
	"species_frames",
	"species_records",
	"reliable_frames",
	"reliable_resends",
	"reliable_acks",
	"reliable_timeouts",
	"datagrams_in",
	"datagrams_out",
	"bytes_in",
	"bytes_out",
	"read_errors",
	"write_errors",
	"would_block",
	"send_drops",
	"send_queue_evictions",
	"handshake_rejects",
	"malformed_frames",
	"input_drops",
	"game_hellos",
	"scans",
	"scan_cards",
	"game_acks",
	"beacon_frames",
	"codex_frames",
	"catchup_ticks",
	"resyncs",
	"state_drops",
}

// gaugeNames is indexed by Gauge.
var gaugeNames = [NumGauges]string{
	"players",
	"sessions",
	"reliable_backlog_bytes",
	"reliable_oldest_ms",
	"send_queue_high_water",
	"send_lock_wait_microseconds",
	"send_pack_microseconds",
	"input_queue_high_water",
	"game_sessions",
}
