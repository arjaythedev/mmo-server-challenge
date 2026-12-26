# The campaign's one-command workflows
.PHONY: validate rig-build rig-clean bench-local bench-rig docs-check

validate:
	bash tools/validate.sh

rig-build:
	cargo build --release -p tide-server -p tide-bot
	cp $${HOME}/.cache/cargo-target/release/tide-server /fast/rig-tidepool/
	cp $${HOME}/.cache/cargo-target/release/tide-bot /fast/rig-tidepool/

rig-clean:
	pkill -x tide-server 2>/dev/null; true
	pkill -f tide-bridge 2>/dev/null; true
	pkill -f tide-bot 2>/dev/null; true

bench-local:
	cd /fast/rig-tidepool && \
	  $${HOME}/.cache/cargo-target/release/tide-bot --port 7100 --seed 12345 \
	  --terrain data/archipelago_terrain.txt --mode hold --count 1000 --secs 60

docs-check:
	@echo "the README: $$(wc -l < README.md) lines, the DESIGN: $$(wc -l < DESIGN.md) lines, the catalog: $$(wc -l < $${HOME}/dev/src/arjaythedev/OPTIMIZATION-CATALOG.md) methods"
