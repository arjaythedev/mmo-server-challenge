.PHONY: build test test-js vet race fmt check bench clean

build:
	go build ./...

test:
	go test ./...

test-js:
	@if command -v node >/dev/null 2>&1; then node --test web/*.test.js; else echo "node not found; skipping JS tests"; fi

vet:
	go vet ./...

race:
	go test -race ./...

fmt:
	@out="$$(gofmt -l .)"; if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

check: fmt build vet test race test-js

bench:
	./scripts/bench.sh $(ARGS)

clean:
	rm -rf bin
