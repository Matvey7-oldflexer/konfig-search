# Задачи и правила оптимизации КОНФИГ (Cloudflare D1)

> [!IMPORTANT]
> ## Обязательное правило после каждого обновления и добавления товаров
> **После каждого обновления кода, изменения схемы БД, добавления новых товаров, магазинов или скриптов синхронизации необходимо обязательно проводить аудит и оптимизацию SQL-запросов, чтений (`rows_read`) и записей (`rows_written`) в базу данных Cloudflare D1.**
>
> Целевой бюджет на бесплатном тарифе Cloudflare D1 Free Tier:
> - Лимит записи: **100 000 `rows_written` / сутки UTC** (целевой рабочий расход — не более **3 000–5 000** строк/день).
> - Лимит чтения: **5 000 000 `rows_read` / сутки UTC** (сброс всех квот в `00:00 UTC` / `05:00 +05:00`).

---

## Обязательный чек-лист оптимизации D1 после каждого обновления

1. **Никакого runtime/cron DDL:**
   - Запрещено вызывать `CREATE INDEX`, `DROP INDEX`, `ALTER TABLE` внутри `scheduled()` или публичных/админских HTTP-запросов. Все изменения индексов и схемы оформляются только через SQL-файлы в `migrations/`.
2. **Delta `WHERE` на каждом `UPDATE` и `UPSERT`:**
   - Любой `INSERT ... ON CONFLICT DO UPDATE` и `UPDATE` должен иметь условие `WHERE`, исключающее перезапись строк, у которых данные не изменились (`0` `rows_written` при отсутствии изменений).
3. **Дедупликация `price_history` по точке изменения (change-point):**
   - Записывать строку в `price_history` только если изменились `min_price`, `max_price`, `best_store_id` или `offer_count` по сравнению с последней сохранённой точкой товара (либо истории ещё нет). Не дублировать одинаковые дневные снимки.
4. **Точечное обновление `catalog_items` без каскадного переписывания индексов:**
   - Обновлять материализованные поля (`best_price`, `offers_count`, `store_spread_rub`, `history_drop_rub` и т.д.) только для `item_id`, у которых реально изменились офферы или история цен, и отсекать мелкий шум пересчёта `AVG` (< 50 ₽).
5. **Сохранение прогретого `catalog_cache` при холостом синке:**
   - Не вставлять новую запись в `sync_log` и не вызывать `DELETE FROM catalog_cache`, если за синхронизацию ничего не изменилось (иначе сбивается `sync_log.id` и пересобираются кэши). Не дублировать `invalidateD1CatalogCache` подряд.
6. **Контроль стоимости индексов (чтение vs запись):**
   - Перед добавлением нового индекса проверять план выполнения через `EXPLAIN QUERY PLAN`.
   - Удалять дублирующие индексы и использовать partial-индексы (`WHERE in_stock = 1 AND is_trap = 0 AND ... > 0`) для разреженных полей (`history_drop_pct`, `store_spread_pct`).
7. **Ограничение массовых скриптов импорта (`scripts/`):**
   - Скрипты `autonomous_sync.py`, `import_dnsight_db.py`, `deduplicate_catalog.py` обязаны отслеживать накопленный `rows_written` и останавливаться до достижения защитного потолка (`--max-remote-rows-written`, <= `85 000`).
8. **Проверка после деплоя/импорта:**
   - Выполнить `npm run typecheck`, `npm test`, проверить статистику `npx wrangler d1 info konfig-db --json` и убедиться, что в админ-панели отображается реальный расход cron и синка.

---

## Текущие задачи проекта

### Выполнено
- [x] Проанализирован инцидент превышения квоты записи D1 (`125 843` записей в `04:00 UTC` из-за автосоздания 7 индексов в `scheduled()` и лишних ежедневных записей).
- [x] Удалён вызов `ensureOptimizationIndexes()` из `scheduled()` в `worker/src/index.ts` и `worker/src/db.ts`.
- [x] Добавлена change-point дедупликация `price_history`, точечный `refreshMaterializedCatalogStats`, сохранение `catalog_cache` при пустых синках, lazy-on-error `ensureAlertsOwnerColumn`, rate-limiter публичных записей и ранняя защита `isD1QuotaBlocked()`.
- [x] Подключена инструментация `instrumentD1` для `scheduled()` (`/cron/live-sync`) и ручного синка из админ-панели (`trigger_sync`), отключён принудительный сброс телеметрии на `GET /api/admin/overview`.
- [x] Добавлены `--max-remote-rows-written` и дедупликация `price_history` в `scripts/autonomous_sync.py`.
- [x] Подготовлена миграция `migrations/0008_d1_write_optimization.sql` для очистки лишних индексов и перевода `idx_items_active_cat_drop` / `idx_items_active_cat_spread` в partial-индексы.
- [x] Применена оптимизация индексов `migrations/0008_d1_write_optimization.sql` на локальной и удалённой БД D1 (расход: `2 937 rows_written`).
- [x] Обновлена база DNSight (`dnsight.db` с разделом RAM DIMM) и загружена дельта по `ram` в локальную и удалённую D1 (`20 658 rows_written`).
- [x] Выполнен комплексный аудит и оптимизация D1 (декабрь 2026):
  - Удалены неиспользуемые индексы `idx_items_active_drop` и `idx_items_active_spread` и весь runtime/cron DDL перенесён в `migrations/0009_audit_hardening.sql` и `migrations/0010_bootstrap_materialized.sql`.
  - Унифицирован `delta_hash` (`price|in_stock`), разделены ключ версии кэша (`COALESCE((SELECT MAX(id) FROM sync_log WHERE updated > 0), id, 0)`) и время проверки в `sync_log`, устранено повторное чтение `store_offers` за счёт переиспользования загруженных данных в `refreshMaterializedCatalogStats` и `recordDailyHistoryAndEvaluateAlerts`.
  - Внедрён единый суточный счётчик бюджета записи D1 (`scripts/d1_budget.py`, потолок `85 000 rows_written` / сутки UTC) и скрипт сверки/восстановления целостности `scripts/verify_d1_integrity.py`.
  - Проведены замеры `EXPLAIN QUERY PLAN` по горячим запросам на локальной D1 SQLite: `store_offers` использует `idx_offers_stock_store_ver`, `catalog_fts` — нативный индекс `0:M5`, `price_history` / `sync_source_state` / `user_sessions` — первичные ключи (`sqlite_autoindex_*`), `price_alerts` — `idx_alerts_owner`.
  - В `scripts/verify_d1_integrity.py` добавлен режим `--remote` и `--repair` с квотным бюджетом `D1DailyBudget`, хирургическим пересчётом только затронутых позиций и однопроходными запросами аудита (проверены через `EXPLAIN QUERY PLAN`: `k07_window` и `agg_cte` используют `idx_offers_stock_store_ver`, `best_store` `NOT EXISTS` — PK `sqlite_autoindex_store_offers_1`, `k01_chunk` — `idx_offers_item_stock_price`); добавлен полный сценарий выкладки `full-update.bat` / `full-update.ps1`.

### Ожидает выполнения после очередного деплоя и утреннего крона (`04:00 UTC`)
- [ ] Применить миграции `0009_audit_hardening.sql` и `0010_bootstrap_materialized.sql` на удалённой D1 (предварительно `reconcile_d1_migrations.py --remote` dry-run и бэкап), задеплоить обновлённый Worker и проверить расход `npx wrangler d1 info konfig-db --json`.
