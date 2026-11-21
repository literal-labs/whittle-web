.PHONY: check verify-gate
check:
	node tools/release-gate.mjs

verify-gate:
	node tools/release-gate.mjs --verify
