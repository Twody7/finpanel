.PHONY: dev test test-backend test-frontend test-backup e2e screenshots lint typecheck build migrate backup restore rotate-master-key check-secrets gen-client gen-docs

BACKEND=cd backend && uv run
FRONTEND=cd frontend && pnpm

dev:
	docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

test: test-backend test-frontend

test-backend:
	$(BACKEND) pytest -q

test-frontend:
	$(FRONTEND) test -- --run

e2e:
	$(FRONTEND) exec playwright test

# The README's, the docs' and the guide's own finpanel images, from an invented demo household
# on a throwaway stack (scripts/screenshots.sh). Commit what it changes under docs/images/ and
# frontend/public/guide/enable-banking/.
screenshots:
	./scripts/screenshots.sh

lint:
	cd backend && uv run ruff check . && uv run ruff format --check .
	cd frontend && pnpm lint && pnpm exec prettier --check src e2e

typecheck:
	$(BACKEND) mypy src
	$(FRONTEND) exec tsc --noEmit

build:
	docker compose build

migrate:
	$(BACKEND) alembic upgrade head

# Shortcuts for the Docker-only commands in docs/guides/backups.md.
backup:
	docker compose run --rm --build backup

restore:
	docker compose run --rm --build restore $(if $(filter 1 yes true,$(REPLACE)),--replace) $(FILE)

# Old and new backup/restore against each other in a throwaway compose project.
test-backup:
	./scripts/tests/backup-roundtrip.sh

rotate-master-key:
	$(BACKEND) python -m finpanel.core.rotate_key --old "$(OLD)" --new "$(NEW)"

check-secrets:
	gitleaks detect --source . --no-banner

gen-client:
	cd backend && FINPANEL_ENV=development FINPANEL_PUBLIC_URL=http://x FINPANEL_MASTER_KEY=$$(openssl rand -base64 32) DATABASE_URL=postgresql+asyncpg://x:y@localhost/z uv run python -c "import json,finpanel.main as m; print(json.dumps(m.create_app().openapi()))" > ../frontend/openapi.json
	$(FRONTEND) exec openapi-typescript openapi.json -o src/shared/api/schema.d.ts
	$(FRONTEND) exec prettier --write src/shared/api/schema.d.ts

# docs/guides/enable-banking.md, docs/guides/google-drive.md, docs/legal/*.md and
# frontend/public/legal/* from the app's own copy (frontend/src/docsgen/render.ts). Commit what
# it changes: CI's contract job fails on a stale file, as it does for gen-client.
gen-docs:
	pnpm --dir frontend gen:docs
