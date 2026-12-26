# КОНФИГ v4.5 — Поисковик техники РФ, карта цен и инженерный конфигуратор ПК

Независимый поисковик и аналитическая платформа электроники по магазинам России, работающая на **Cloudflare Workers + D1** с автономным обновлением каталога через **GitHub Actions**.

## Версионирование
- **Версия продукта (Worker / UI / package.json):** `4.5.0` (API `4.5`)
- **Версия схемы БД (migrations/):** `0010` (`migrations/0001_init.sql` .. `migrations/0010_bootstrap_materialized.sql`)
- **Версия снимка и манифеста:** `static/_snap/manifest.json` (`generated_at_iso`, SHA-256 контрольные суммы)
- **Идентификатор сборки:** `2026-12-18-audit-hardened` (отдаётся через `/api/health`)

## Рекомендуемый локальный запуск

Основной сервер платформы (все API, D1 SQLite, поиск FTS5, ручной Конфигуратор, HttpOnly сессии, Снайпер цен и Коллекция) запускается через Wrangler:

```bash
npm ci
npx wrangler d1 migrations apply konfig-db --local
python scripts/reconcile_d1_migrations.py --local
npx wrangler dev --local --port 8787
```

После запуска откройте `http://127.0.0.1:8787/`.

## Назначение Python-компонентов

- `scripts/autonomous_sync.py`, `scripts/import_dnsight_db.py`, `scripts/deduplicate_catalog.py` — ETL-конвейер сбора витрин, канонического матчинга, дедупликации и безопасной инкрементальной выгрузки в D1 с единым суточным бюджетом записи (`scripts/d1_budget.py`, лимит 85 000 `rows_written` / сутки UTC).
- `scripts/verify_fresh_db.py`, `scripts/verify_d1_integrity.py`, `scripts/reconcile_d1_migrations.py` — проверка чистого развёртывания, целостности локальной D1 и согласования миграций.
- `scripts/generate_static_snapshot.py` — атомарная пересборка резервного снимка `static/_snap/` во временной папке с регрессионными проверками и `manifest.json`.
- `app.py` — упрощённый автономный legacy-сервер только для базового сценария подбора ПК без маршрутов каталога, поиска FTS5, ручного конфигуратора и D1-сессий.

## Проверки перед релизом и после развёртывания

```bash
npm run typecheck
npm test
python -B -m unittest discover -s tests -v
python scripts/verify_fresh_db.py
python scripts/verify_d1_integrity.py --local
npm run snapshot:build
powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -DryRun -NoPause
```

После деплоя проверьте `GET /api/health` (версия `4.5.0`, `schema_version: 10`, `data_origin: d1`) и `npx wrangler d1 info konfig-db --json` (`rows_written_24h`, отсутствие лишних записей).

## Настройка GitHub Actions для автообновления базы D1

В `Settings -> Secrets and variables -> Actions` добавьте секреты:
- `CLOUDFLARE_API_TOKEN` — токен Cloudflare с правом `Account -> D1 -> Edit`
- `CLOUDFLARE_ACCOUNT_ID` — идентификатор аккаунта Cloudflare (опционально `CLOUDFLARE_D1_DB_ID`)
