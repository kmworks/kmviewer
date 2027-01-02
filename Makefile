export PATH := $(HOME)/.nsh/bin:$(PATH)

.PHONY: check build lint lint-core test test-core test-macos run package-macos fixtures bump minor major

check:
	nsh check

build:
	nsh build

lint:
	$(MAKE) lint-core
	$(MAKE) check

lint-core:
	cargo fmt --all -- --check
	# Vendored crates under crates/mareader-* keep upstream style and lints.
	cargo clippy --workspace --exclude mareader-epub --exclude mareader-reflow --all-targets --locked -- -D warnings

# Rust unit tests for our own crates (crates/reader-* + ext/kmviewer-native),
# without building NSH's headless runner.
test-core:
	cargo test --workspace --exclude mareader-epub --exclude mareader-reflow --locked

test: test-core
	python3 scripts/make_fixtures.py
	nsh test

test-macos:
	python3 scripts/make_fixtures.py
	nsh test --target macos --headless App.test.tsx
	nsh test --target macos --headless tests/macos/selection.test.tsx

run:
	nsh run --target macos

package-macos:
	nsh package --target macos --sign - -o dist
	bash packaging/macos/embed_quicklook.sh dist/KMViewer.app - $(shell uname -m)
	bash packaging/macos/make_dmg.sh dist/KMViewer.app dist/kmviewer_arm64.dmg

fixtures:
	python3 scripts/make_fixtures.py /tmp/kmviewer-demo.cbz

# Version bumps: pushing the nsh.json change to main triggers .github/workflows/release.yml.
bump:
	python3 scripts/bump.py patch

minor:
	python3 scripts/bump.py minor

major:
	python3 scripts/bump.py major
