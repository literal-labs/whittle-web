.PHONY: serve test test-browser check verify-gate
.DEFAULT_GOAL := check

serve:
	python3 tools/serve.py --port 8765

test:
	node tools/update-offline.mjs --check
	node tools/check-chat-tools.mjs
	node tools/check-sampler.mjs
	node tools/check-speculation.mjs
	node tools/check-recurrence.mjs
	node --test tests/zim/*.test.mjs

test-browser:
	node tools/check-offline-workspace.mjs --checks shell

check:
	node tools/release-gate.mjs

verify-gate:
	node tools/release-gate.mjs --verify
