# Iqrah — common commands.  Run `make` (or `make help`) to list them.
# On Windows: use WSL or Git Bash with make installed (e.g. `winget install ezwinports.make`).

COMPOSE := docker compose
DB_USER ?= quran_user
DB_NAME ?= quran_db

.DEFAULT_GOAL := help
.PHONY: help setup up down restart logs ps build-images db db-shell dev-api dev-web build test clean lan

help: ## List the commands
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

setup: ## First time: create .env and install the web dependencies
	@test -f .env || (cp .env.example .env && echo "Created .env from .env.example")
	cd front && npm ci

# ─── Full stack in Docker ─────────────────────────────────────────────────────

up: ## Build and start database + API + web app (http://localhost:8000)
	$(COMPOSE) up -d --build

down: ## Stop everything (data is kept)
	$(COMPOSE) down

restart: ## Restart all containers
	$(COMPOSE) restart

logs: ## Follow the logs (make logs s=api for one service)
	$(COMPOSE) logs -f $(s)

ps: ## Show container status
	$(COMPOSE) ps

build-images: ## Build the Docker images without starting them
	$(COMPOSE) build

# ─── Local development (hot reload) ───────────────────────────────────────────

db: ## Start only the database in Docker
	$(COMPOSE) up -d postgres

db-shell: ## Open psql in the database
	$(COMPOSE) exec postgres psql -U $(DB_USER) -d $(DB_NAME)

dev-api: db ## Run the API locally on :8080 (needs Java 17+ and Maven)
	cd api && mvn spring-boot:run

dev-web: ## Run the web app locally on :4200, reachable from the local network
	cd front && npm start

# ─── Build, test, clean ───────────────────────────────────────────────────────

build: ## Build the API jar and the production web app
	cd api && mvn -B -q package -DskipTests
	cd front && npx ng build --configuration production

test: ## Run the API tests
	cd api && mvn -B test

clean: ## Remove build outputs
	rm -rf api/target front/dist front/.angular

lan: ## Show the addresses to open the app from a phone on the same Wi-Fi
	@echo "Docker stack: http://<ip>:$${WEB_PORT:-8000}    Dev server: http://<ip>:4200"
	@(hostname -I 2>/dev/null || ipconfig getifaddr en0 2>/dev/null || ipconfig 2>/dev/null | grep -i "IPv4") | tr ' ' '\n' | grep -E '^[0-9.]+$$|IPv4' | sed 's/^/  /'
