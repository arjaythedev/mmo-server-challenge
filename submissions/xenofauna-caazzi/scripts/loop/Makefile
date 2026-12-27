UV ?= uv

.PHONY: sync lock lint fmt typecheck test check

sync: ## install the locked dev environment
	$(UV) sync --locked --dev

lock: ## resolve and refresh uv.lock
	$(UV) lock

lint: ## report lint and formatting findings, change nothing
	$(UV) run ruff check .
	$(UV) run ruff format --check .

fmt: ## rewrite files: format first, then safe autofixes
	$(UV) run ruff format .
	$(UV) run ruff check --fix .

typecheck: ## static types; ty is the only checker
	$(UV) run ty check

test: ## run the loop tool test suite
	$(UV) run pytest

check: lint typecheck test ## the full Python gate
