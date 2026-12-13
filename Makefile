.PHONY: test regression backend frontend icons package sync sync-docs clean

test:
	cd backend && go test -v ./...

regression:
	bash scripts/run-regression-suite.sh

backend:
	cd backend && CGO_ENABLED=0 go build -ldflags="-s -w" -o ../desktop/bin/linux-x64/jetlite-core .

frontend:
	cd frontend && npm run build

icons:
	python3 scripts/generate-icons.py

package:
	bash scripts/package-all.sh

sync:
	bash scripts/sync-all.sh "chore: sync MASTERBRAIN updates to GitHub and Google Drive"

sync-docs:
	bash scripts/sync-all.sh --docs-only "docs: sync MASTERBRAIN documentation updates"

clean:
	rm -rf dist frontend/dist desktop/bin
