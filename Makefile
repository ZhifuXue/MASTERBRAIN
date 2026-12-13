.PHONY: test regression backend frontend icons package clean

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

clean:
	rm -rf dist frontend/dist desktop/bin
