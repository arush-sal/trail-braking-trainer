SHELL := /usr/bin/env bash
.SHELLFLAGS := -euo pipefail -c
.DEFAULT_GOAL := help

VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
export VERSION
GOLANGCI := golangci-lint run --config ../.golangci.yml ./...
WASM_OUT := apps/web/public/wasm
# chromium | firefox | webkit (CI runs each)
E2E_PROJECT ?= chromium
E2E_SPECS ?=
RELEASE_DIR := dist-release
BUILD_OUTPUT := deploy/.cloudflare/output/v1
RELAY_OUTPUT := deploy/relay/.cloudflare/output/v1
APK_OUTPUT := apps/companion/android/app/build/outputs/apk
REL_VERSION = $(patsubst v%,%,$(VERSION))
REL_NAME = trail-braking-trainer_$(REL_VERSION)
SYFT_SKIP := $(foreach d,.git .worktrees node_modules **/node_modules apps/web/dist apps/web/dist-e2e \
	$(RELEASE_DIR) deploy/.cloudflare test-results playwright-report,--exclude './$(d)')
export SYFT_CHECK_FOR_APP_UPDATE := false

.PHONY: help setup dev test lint build security clean \
	test-e2e smoke-test test-wasm perf sbom verify-dist package test-release test-dist scan-dist voice android android-sbom

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

setup: ## Install pinned npm deps and verify Go modules
	npm ci
	go -C core mod download
	go -C core mod verify

dev: wasm ## Vite dev server (rebuild WASM manually with `make wasm`)
	npm run dev

test: ## Go (race) and frontend unit suites
	go -C core test -race -count=1 ./...
	npm test
	scripts/test-release.sh
	scripts/test-osv-pr-diff.sh

test-release: ## Packaging/verification script assertions (reproducible tarball, failure paths)
	scripts/test-release.sh

lint: ## go vet (native + js/wasm), golangci-lint, eslint, typecheck
	go -C core vet ./...
	GOOS=js GOARCH=wasm go -C core vet ./...
	cd core && $(GOLANGCI)
	cd core && GOOS=js GOARCH=wasm $(GOLANGCI)
	npm run lint
	npm run typecheck

wasm:
	scripts/build-wasm.sh $(WASM_OUT)

build: wasm ## Site in apps/web/dist (Go WASM + Vite) + Worker Build Output in deploy/.cloudflare (ADR 0020) + the relay's in deploy/relay/.cloudflare (ADR 0021); fails on test-only code
	VITE_APP_VERSION=$(VERSION) npm run build
	scripts/check-dist.sh apps/web/dist
	rm -rf deploy/.cloudflare
	cd deploy && TBT_APP_VERSION=$(REL_VERSION) CF_SEND_TELEMETRY=false DO_NOT_TRACK=1 npx --no-install cf build
	scripts/check-build-output.sh $(BUILD_OUTPUT)
	rm -rf deploy/relay/.cloudflare
	cd deploy/relay && CF_SEND_TELEMETRY=false DO_NOT_TRACK=1 npx --no-install cf build
	scripts/check-build-output.sh --relay $(RELAY_OUTPUT)

security: ## govulncheck, OSV-Scanner, Trivy fs, zizmor (tools must be on PATH)
	cd core && govulncheck ./...
	osv-scanner scan source --recursive .
	trivy fs --scanners vuln,secret,misconfig --severity HIGH,CRITICAL --exit-code 1 .
	zizmor --persona=regular .github/workflows

android: ## Companion debug APK, unsigned minified release, unit tests, lint and signing checks (JDK 21, ANDROID_HOME; ADR 0022) -> apps/companion/android/app/build/outputs/apk/debug
	npm run sync -w apps/companion
	@! grep -rlF -f <(sed '/^#/d;/^$$/d' scripts/test-only-markers.txt) -e __tbtScan -e tbt-dev-token-store apps/companion/dist \
		|| { echo "the app bundle contains test-only code" >&2; exit 1; }
	echo '621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8  apps/companion/android/gradle/wrapper/gradle-wrapper.jar' | sha256sum -c - # gradle-9.9.4-wrapper.jar.sha256 on services.gradle.org
	cd apps/companion/android && ./gradlew assembleDebug assembleRelease testDebugUnitTest lintDebug
	scripts/test-sign-apk.sh $(APK_OUTPUT)/release/app-release-unsigned.apk $(APK_OUTPUT)/debug/app-debug.apk

APK_SBOM := apps/companion/android/app/build/sbom
android-sbom: ## Syft SPDX JSON of the phone app in dist-release/: libraries in the release build + npm production deps; blocking Trivy scan
	cd apps/companion/android && ./gradlew -q -I sbom-lock.gradle :app:dependencies --configuration releaseRuntimeClasspath --write-locks >/dev/null
	mkdir -p $(RELEASE_DIR) $(APK_SBOM)
	mv apps/companion/android/app/gradle.lockfile $(APK_SBOM)/
	cp package-lock.json $(APK_SBOM)/
	syft scan dir:$(APK_SBOM) -q --source-name trail-braking-trainer-android --source-version $(REL_VERSION) \
		-o spdx-json=$(RELEASE_DIR)/$(REL_NAME)_android.spdx.json
	jq -e '[.packages[].externalRefs[]?.referenceLocator] | (any(startswith("pkg:maven/com.google.zxing/core@")) and any(startswith("pkg:npm/%40capacitor/core@")))' \
		$(RELEASE_DIR)/$(REL_NAME)_android.spdx.json >/dev/null || { echo "the Android SBOM lacks Android or npm components" >&2; exit 1; }
	trivy sbom --severity HIGH,CRITICAL --exit-code 1 $(RELEASE_DIR)/$(REL_NAME)_android.spdx.json

clean: ## Remove build outputs
	rm -rf apps/web/dist apps/web/dist-e2e $(WASM_OUT) $(RELEASE_DIR) deploy/.cloudflare deploy/relay/.cloudflare

test-wasm: wasm ## Shared frame fixtures + TS mock frames through the built core.wasm (Node)
	npm run test:wasm -w apps/web

test-e2e: build ## Playwright tests against an e2e-mode bundle (E2E_PROJECT, default Chromium; E2E_SPECS, default all); checks prod has no test hooks or test driver
	scripts/check-dist.sh apps/web/dist
	VITE_APP_VERSION=$(VERSION) npm run build -w apps/web -- --mode e2e --outDir dist-e2e
	npm run build -w apps/companion -- --mode e2e --outDir dist-e2e
	npx playwright test $(E2E_SPECS) $(addprefix --project=,$(E2E_PROJECT)) --output=test-results/e2e

.NOTPARALLEL: smoke-test # both suites use the same build and port
smoke-test: E2E_PROJECT := chromium firefox webkit
smoke-test: test-e2e test-dist ## Every browser test in Chromium, Firefox and WebKit, then the production bundle; run before each release tag (ADR 0025)

sbom: ## Syft SPDX JSON in dist-release/: source (all npm incl. dev, Go, Actions) + web bundle (prod npm, Go)
	mkdir -p $(RELEASE_DIR)
	SYFT_JAVASCRIPT_INCLUDE_DEV_DEPENDENCIES=true syft scan dir:. -q $(SYFT_SKIP) \
		--source-name trail-braking-trainer --source-version $(REL_VERSION) \
		-o spdx-json=$(RELEASE_DIR)/$(REL_NAME)_source.spdx.json
	syft scan dir:. -q $(SYFT_SKIP) --select-catalogers -github \
		--source-name trail-braking-trainer-web --source-version $(REL_VERSION) \
		-o spdx-json=$(RELEASE_DIR)/$(REL_NAME)_web.spdx.json
	@for f in $(RELEASE_DIR)/$(REL_NAME)_{source,web}.spdx.json; do \
		jq -e '[.packages[].externalRefs[]?.referenceLocator] | (any(startswith("pkg:golang/github.com/arush-sal/trail-braking-trainer/core")) and any(startswith("pkg:npm/react@")))' $$f >/dev/null \
			|| { echo "$$f lacks Go core or npm components" >&2; exit 1; }; done

package: sbom ## Reproducible release tarball + checksums.txt from apps/web/dist (run make build first)
	scripts/package-release.sh $(REL_VERSION) $(RELEASE_DIR)

verify-dist: ## Recheck checksums.txt and every bundle file against build-manifest.json
	scripts/verify-release.sh --local $(REL_VERSION) $(RELEASE_DIR)

test-dist: ## Hook-free Playwright gates (smoke, csp, version, recovery) on the PRODUCTION apps/web/dist, no rebuild
	@[ -f apps/web/dist/index.html ] || { echo "no apps/web/dist (run make build)" >&2; exit 1; }
	scripts/check-dist.sh apps/web/dist
	E2E_DIST=dist npx playwright test $(addprefix --project=,$(E2E_PROJECT)) --output=test-results/dist --grep-invert @hooks \
		smoke.spec csp.spec version.spec recovery.spec

scan-dist: ## Blocking Trivy (vuln+secret, HIGH/CRITICAL) on the packaged bundle's contents and the web SBOM
	d="$$(mktemp -d)"; trap 'rm -rf "$$d"' EXIT; \
	tar -xzf $(RELEASE_DIR)/$(REL_NAME)_web.tar.gz -C "$$d" --no-same-owner; \
	trivy fs --scanners vuln,secret --severity HIGH,CRITICAL --exit-code 1 "$$d"
	trivy sbom --severity HIGH,CRITICAL --exit-code 1 $(RELEASE_DIR)/$(REL_NAME)_web.spdx.json

VOICE_OUT := apps/web/src/audio/voice/cori
VOICE_TMP := tools/voice/.cache
voice: ## Re-render the Built-in voice clips + manifest (dev-only: Python 3.12+, network; ADR 0015)
	mkdir -p $(VOICE_TMP)
	[ -x $(VOICE_TMP)/venv/bin/python ] || python3 -m venv $(VOICE_TMP)/venv
	$(VOICE_TMP)/venv/bin/pip install -q --require-hashes -r tools/voice/requirements.txt
	npx rolldown tools/voice/lines.ts --format esm --file $(VOICE_TMP)/lines.mjs
	node $(VOICE_TMP)/lines.mjs > $(VOICE_TMP)/lines.json
	$(VOICE_TMP)/venv/bin/python -I tools/voice/render.py $(VOICE_TMP)/lines.json $(VOICE_OUT) $(VOICE_TMP)
	npx vitest run --root apps/web src/audio/voice

perf: build ## Performance measurements (headless Chromium) -> test-results/perf.json; soft budget check
	VITE_APP_VERSION=$(VERSION) npm run build -w apps/web -- --mode e2e --outDir dist-e2e
	npx playwright test --project=perf --output=test-results/perf
