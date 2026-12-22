SHELL := /bin/sh
.DEFAULT_GOAL := help

ENV_FILE ?= .env
COMPOSE := INTEGRA_ENV_FILE=$(ENV_FILE) docker compose

.PHONY: help setup check-env config pull build up start dev dev-build stop down restart rebuild \
	ps status health ports logs logs-api logs-worker logs-web logs-db logs-redis \
	shell-api shell-worker shell-web psql redis-cli migrate rules rules-compile \
	minio-check test test-local build-local clean reset build-prod

help: ## Tampilkan daftar shortcut
	@awk 'BEGIN {FS = ":.*## "; printf "Integra Docker shortcuts\n\n"} /^[a-zA-Z0-9_-]+:.*## / {printf "  %-16s %s\n", $$1, $$2} END {printf "\nGunakan ENV_FILE=<path> untuk memilih env file. Default: .env\n"}' $(MAKEFILE_LIST)

setup: ## Buat .env dari .env.example bila belum ada
	@if [ -f "$(ENV_FILE)" ]; then \
		echo "$(ENV_FILE) sudah tersedia"; \
	else \
		cp .env.example "$(ENV_FILE)"; \
		echo "$(ENV_FILE) dibuat. Isi credential OpenRouter, MinIO, dan WA Gateway."; \
	fi

check-env:
	@if [ ! -f "$(ENV_FILE)" ]; then \
		echo "Env file $(ENV_FILE) belum ada. Jalankan: make setup"; \
		exit 1; \
	fi

config: check-env ## Validasi hasil konfigurasi Docker Compose
	@$(COMPOSE) config --quiet
	@echo "Docker Compose config valid ($(ENV_FILE))"

pull: check-env ## Tarik image PostgreSQL dan Redis terbaru
	$(COMPOSE) pull postgres redis

build: check-env ## Build image API, worker, dan web
	$(COMPOSE) build

up: check-env ## Build lalu jalankan semua service di background
	$(COMPOSE) up -d --build

start: up ## Alias untuk make up

dev: check-env ## Jalankan stack dev + hot reload tanpa build ulang image
	$(COMPOSE) up

dev-build: check-env ## Build image lalu jalankan stack dev (setelah dependency/Dockerfile berubah)
	$(COMPOSE) up --build

stop: check-env ## Hentikan service tanpa menghapus container
	$(COMPOSE) stop

down: check-env ## Hentikan dan hapus container/network; volume tetap aman
	$(COMPOSE) down --remove-orphans

restart: check-env ## Restart seluruh service
	$(COMPOSE) restart

rebuild: check-env ## Rebuild dan recreate seluruh container; volume tetap aman
	$(COMPOSE) up -d --build --force-recreate

ps: check-env ## Tampilkan status dan health seluruh container
	$(COMPOSE) ps

status: ps ## Alias untuk make ps

health: check-env ## Periksa health API dari dalam container
	@$(COMPOSE) exec -T api wget -qO- http://localhost:3000/health
	@echo

ports: check-env ## Tampilkan port host yang dipublikasikan
	@$(COMPOSE) port api 3000
	@$(COMPOSE) port web 5173
	@$(COMPOSE) port postgres 5432
	@$(COMPOSE) port redis 6379

logs: check-env ## Ikuti log API, worker, dan web
	$(COMPOSE) logs -f --tail=200 api worker web

logs-api: check-env ## Ikuti log API
	$(COMPOSE) logs -f --tail=200 api

logs-worker: check-env ## Ikuti log worker
	$(COMPOSE) logs -f --tail=200 worker

logs-web: check-env ## Ikuti log dashboard
	$(COMPOSE) logs -f --tail=200 web

logs-db: check-env ## Ikuti log PostgreSQL
	$(COMPOSE) logs -f --tail=200 postgres

logs-redis: check-env ## Ikuti log Redis
	$(COMPOSE) logs -f --tail=200 redis

shell-api: check-env ## Buka shell pada container API
	$(COMPOSE) exec api sh

shell-worker: check-env ## Buka shell pada container worker
	$(COMPOSE) exec worker sh

shell-web: check-env ## Buka shell pada container web
	$(COMPOSE) exec web sh

psql: check-env ## Buka PostgreSQL CLI
	$(COMPOSE) exec postgres psql -U integra -d integra_ai

redis-cli: check-env ## Buka Redis CLI
	$(COMPOSE) exec redis redis-cli

migrate: check-env ## Jalankan migration melalui container API aktif
	$(COMPOSE) exec -T api pnpm db:migrate

rules: check-env ## Validasi seluruh YAML rule di container API aktif
	$(COMPOSE) exec -T api pnpm rules:validate

rules-compile: check-env ## Compile/sinkronkan rule melalui container API aktif
	$(COMPOSE) exec -T api pnpm rules:compile

minio-check: check-env ## Uji koneksi dan bucket knowledge MinIO eksternal
	@$(COMPOSE) run --rm --no-deps api node -e "const{Client}=require('minio');const c=new Client({endPoint:process.env.MINIO_ENDPOINT,port:Number(process.env.MINIO_PORT),useSSL:process.env.MINIO_USE_SSL==='true',accessKey:process.env.MINIO_ACCESS_KEY,secretKey:process.env.MINIO_SECRET_KEY});const b=[['knowledge',process.env.MINIO_BUCKET_RAG||'ai-knowledge']];Promise.all(b.map(([role,name])=>c.bucketExists(name).then(exists=>({role,bucket:name,exists})).catch(e=>({role,bucket:name,exists:false,error:e.code||e.message})))).then(r=>{console.log(JSON.stringify({connected:true,buckets:r},null,2));process.exit(r.every(x=>x.exists)?0:1)}).catch(error=>{console.error(error.code||error.message);process.exit(1)})"

test: check-env ## Jalankan unit test di image API
	$(COMPOSE) run --rm --no-deps api pnpm test

test-local: ## Jalankan seluruh test melalui pnpm host
	pnpm test

build-local: ## Build seluruh workspace melalui pnpm host
	pnpm build

clean: check-env ## Hapus container dan network; named volume tetap dipertahankan
	$(COMPOSE) down --remove-orphans

reset: check-env ## Hapus container DAN seluruh named volume (wajib CONFIRM=1)
	@if [ "$(CONFIRM)" != "1" ]; then \
		echo "Dibatalkan: reset menghapus data PostgreSQL dan Redis."; \
		echo "Jalankan make reset CONFIRM=1 jika benar-benar yakin."; \
		exit 1; \
	fi
	$(COMPOSE) down --volumes --remove-orphans

build-prod: ## Deploy produksi (pm2): install, migrate, build, lalu start/reload API dan worker
	pnpm install --frozen-lockfile
	pnpm db:migrate
	VITE_API_URL=/api/v1 pnpm build
	pm2 startOrReload ecosystem.config.js --update-env
	pm2 save
