# SPDX-License-Identifier: MIT
# Aevum Pay Agent — developer entry points.

ROOT := $(shell pwd)
export PATH := $(ROOT)/.tools/bin:$(PATH)

.PHONY: help install build test test-all deploy check-deploy set-address demo web agent-test e2e e2e-web pages clean

help:
	@echo "Aevum Pay Agent"
	@echo ""
	@echo "  make test        Run the Foundry contract test suite"
	@echo "  make build       Compile the contracts"
	@echo "  make deploy      Deploy AevumPay (reads deploy/.env)"
	@echo "  make check-deploy  Keyless check that the live testnet deployment matches this repo"
	@echo "  make demo        create -> pay -> status on testnet"
	@echo "  make web         Serve the web UI on http://localhost:8080"
	@echo "  make agent-test  Run the zero-dependency agent unit tests"
	@echo "  make e2e         Full local end-to-end (anvil + agent CLI)"
	@echo "  make e2e-web     Full local end-to-end (anvil + headless browser)"
	@echo "  make test-all    All four suites, in order"
	@echo "  make pages       Copy web/ to docs/ for GitHub Pages"
	@echo "  make clean       Remove build artifacts"

test:
	cd contracts && forge test -vv

build:
	cd contracts && forge build

check-deploy:
	node scripts/check-deployment.mjs

test-all: test agent-test e2e e2e-web
	@echo ""
	@echo "All suites passed: contracts, agent unit, CLI e2e, browser e2e."

pages:
	cp web/index.html web/styles.css web/app.js web/abi.js web/config.js docs/
	@echo "docs/ refreshed from web/ (commit to publish on GitHub Pages)."

deploy:
	./deploy/deploy.sh

set-address:
	@if [ -z "$(ADDRESS)" ]; then echo "usage: make set-address ADDRESS=0x..."; exit 1; fi
	./deploy/set-address.sh $(ADDRESS)

demo:
	./deploy/demo.sh

web:
	@echo "Serving web/ on http://localhost:8080"
	python3 -m http.server 8080 --bind 127.0.0.1 --directory web

agent-test:
	node agent/test/unit.mjs

e2e:
	node agent/test/e2e-local.mjs

e2e-web:
	node web/test/e2e.mjs

clean:
	rm -rf contracts/out contracts/cache contracts/broadcast
