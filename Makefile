.PHONY: dev test test-backend test-frontend e2e lint typecheck build migrate backup restore rotate-master-key check-secrets gen-client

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

lint:
	$(BACKEND) ruff check . && $(BACKEND) ruff format --check .
	$(FRONTEND) lint && $(FRONTEND) exec prettier --check src

typecheck:
	$(BACKEND) mypy src
	$(FRONTEND) exec tsc --noEmit

build:
	docker compose build

migrate:
	$(BACKEND) alembic upgrade head

backup:
	./scripts/backup.sh

restore:
	./scripts/restore.sh $(FILE)

rotate-master-key:
	$(BACKEND) python -m finpanel.core.rotate_key --old "$(OLD)" --new "$(NEW)"

check-secrets:
	gitleaks detect --source . --no-banner

gen-client:
	cd backend && FINPANEL_ENV=development FINPANEL_PUBLIC_URL=http://x FINPANEL_MASTER_KEY=$$(openssl rand -base64 32) DATABASE_URL=postgresql+asyncpg://x:y@localhost/z uv run python -c "\
import json, finpanel.main as m; \
doc = m.create_app().openapi(); \
prefix = '/api/v1'; \
doc['paths'] = {(k[len(prefix):] or '/') if k.startswith(prefix) else k: v for k, v in doc['paths'].items()}; \
print(json.dumps(doc))" > ../frontend/openapi.json
	$(FRONTEND) exec openapi-typescript openapi.json -o src/shared/api/schema.d.ts
