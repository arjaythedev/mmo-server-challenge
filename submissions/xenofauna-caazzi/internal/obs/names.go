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
}

// counterNames is indexed by Counter. Metric output appends "_total".
var counterNames = [NumCounters]string{
	"ticks",
	"late_ticks",
	"missed_ticks",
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
	"handshake_rejects",
	"malformed_frames",
}

// gaugeNames is indexed by Gauge.
var gaugeNames = [NumGauges]string{
	"players",
	"sessions",
	"reliable_backlog_bytes",
	"reliable_oldest_ms",
}
