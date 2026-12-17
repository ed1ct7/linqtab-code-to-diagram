# linqtab-code-to-diagram

[English version (README.md)](./README.md)

Превратите любой репозиторий в **живую многоуровневую карту архитектуры или ER-схему базы данных** в [Linqtab](https://linqtab.com) за 2 минуты — без внешних зависимостей и без траты токенов LLM на чтение кода.

- **Архитектура модулей (`--mode modules`)**: сканирует репозитории на TypeScript/JavaScript, Python, Go, Rust, C# и GDScript, группирует модули/пакеты и вытаскивает межмодульные импорты с подписями символов.
- **Схема БД (`--mode db`)**: разбирает Drizzle (`pgTable`/`mysqlTable`/`sqliteTable`), Prisma (`schema.prisma`) и SQL (`CREATE TABLE` / `ALTER TABLE ... FOREIGN KEY`) в блоки таблиц с колонками (`PK`/`FK`) и стрелками внешних ключей между строками.
- **Обновление на месте**: каждый блок хранит устойчивый ключ `{ path, name }`, поэтому повторный прогон обновляет схему, сохраняя вашу ручную раскладку и привязанные задачи.
- **Локально или сразу в Linqtab**: выгрузка в JSON через `--out` или отправка по MCP / Public API через `--push`.

## Быстрый старт за 2 минуты

Требуется **Node.js 20+**.

```bash
# 1. Собрать карту модулей и зависимостей в JSON
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --out architecture.json

# 2. Собрать ER-схему базы данных в JSON
npx github:ed1ct7/linqtab-code-to-diagram --mode db --out db-schema.json
```

Отправка схемы сразу в Linqtab из CLI:

```bash
export LINQTAB_TOKEN="ваш_личный_mcp_токен"

# Пробная проверка (без записи на сервере)
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --dry-run --push

# Создать или обновить схему в Linqtab
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --push
```

> В Windows PowerShell: `$env:LINQTAB_TOKEN="ваш_личный_mcp_токен"`

## Подключение ИИ-агента к Linqtab (MCP)

### 1. Выпустите личный токен в Linqtab

1. Откройте **Настройки аккаунта** в Linqtab → раздел **ИИ-агенты**.
2. Укажите название токена (например, `Claude Code`) и выберите **организацию**.
3. В разделе **Области** убедитесь, что включено **Планирование** (Задачи и Документы включены по умолчанию).
4. Отметьте галочку **Разрешить изменения**, чтобы агент мог вызывать `draw_diagram` и работать с задачами.
5. Нажмите **Выпустить** и сразу скопируйте токен (он показывается один раз).

> Важно: не кладите токен в `.mcp.json` и не коммитьте его в репозиторий.

### 2. Подключите клиент к `https://linqtab.com/api/mcp`

**Claude Code:**

```bash
claude mcp add --transport http linqtab https://linqtab.com/api/mcp \
  --header "Authorization: Bearer <YOUR_TOKEN>"
```

**Cursor / VS Code** (`mcp.json` / `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "linqtab": {
      "url": "https://linqtab.com/api/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.linqtab]
url = "https://linqtab.com/api/mcp"
http_headers = { Authorization = "Bearer <YOUR_TOKEN>" }
```

### 3. Подключите готовый скилл агента (по желанию)

Скопируйте [`skills/linqtab-architecture/SKILL.md`](./skills/linqtab-architecture/SKILL.md) в каталог скиллов проекта или агента (например, `.claude/skills/linqtab-architecture/SKILL.md`). После этого достаточно попросить агента:

> «Построй карту архитектуры этого репозитория в Linqtab и привяжи открытые задачи к соответствующим модулям».

Агент сам вызовет `list_projects`, `list_diagrams`, `get_diagram` и `draw_diagram` в связке с `npx github:ed1ct7/linqtab-code-to-diagram`.

## Флаги CLI

| Флаг | По умолчанию | Описание |
|---|---|---|
| `--root <dir>` | `process.cwd()` | Корневой каталог репозитория |
| `--mode <modules\|db>` | `modules` | Режим сканирования |
| `--config <path>` | `.linqtab-diagram.json` | Путь к опциональному конфигу |
| `--name <title>` | `Architecture Map` / `DB Schema` | Название новой схемы |
| `--diagram-id <id>` | — | ID существующей схемы для обновления на месте |
| `--module <a,b>` | — | Фильтр по модулю, каталогу или таблице (через запятую) |
| `--max-blocks <n>` | `500` | Ограничение числа блоков (в пределах `100`/схема, `500` всего) |
| `--out <path>` | — | Сохранить JSON-схему в файл |
| `--dry-run` | `false` | Передать `dryRun: true` (проверка без записи) |
| `--push` | `false` | Отправить схему в Linqtab |
| `--transport <mcp\|public-api>` | авто | Транспорт: `/api/mcp` или `/api/public/v1` |
| `--product-id <id>` | авто (MCP) | ID проекта (обязателен для Public API или если в MCP несколько проектов) |
| `-v, --version` | — | Показать версию |
| `-h, --help` | — | Показать справку |

### Переменные окружения для `--push`

| Переменная | Описание |
|---|---|
| `LINQTAB_URL` | Базовый URL Linqtab (по умолчанию `https://linqtab.com`) |
| `LINQTAB_TOKEN` | Личный MCP-токен (`Authorization: Bearer ...` на `/api/mcp`) |
| `LINQTAB_API_TOKEN` | Токен Public API с правом `diagrams:write` (`POST /api/public/v1/products/:id/diagrams/import`) |
| `LINQTAB_PRODUCT_ID` | ID проекта по умолчанию |

## Опциональный конфиг `.linqtab-diagram.json`

Положите `.linqtab-diagram.json` в корень репозитория, чтобы явно задать подсистемы, корни или исключения:

```json
{
  "name": "Backend Architecture",
  "roots": ["services", "packages"],
  "exclude": ["legacy", "examples"],
  "subsystems": [
    {
      "id": "core",
      "title": "Core Services",
      "description": "Auth, billing, and user accounts",
      "modules": ["auth", "billing", "users"]
    }
  ],
  "dbPaths": ["services/api/src/db", "migrations"]
}
```

## Примеры и лимиты

Готовые примеры JSON лежат в [`examples/`](./examples/):
- [`examples/modules-architecture.json`](./examples/modules-architecture.json)
- [`examples/db-schema.json`](./examples/db-schema.json)

CLI автоматически соблюдает лимиты импорта Linqtab (`100` блоков на схему, `500` всего, глубина `6`, `2000` связей, `100` строк в блоке) и проверяет, что все ссылки ведут на существующие блоки и строки.

## Лицензия

MIT — см. [LICENSE](./LICENSE).
