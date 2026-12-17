# linqtab-code-to-diagram

[Русская версия (README.ru.md)](./README.ru.md)

Turn any repository into a **live, multi-level architecture map or database ER diagram** in [Linqtab](https://linqtab.com) in 2 minutes — with zero runtime dependencies and zero LLM tokens spent scanning your code.

- **Module architecture (`--mode modules`)**: scans TypeScript/JavaScript, Python, Go, Rust, C#, and GDScript repositories, groups modules/packages, and extracts cross-module imports with symbol labels.
- **Database schema (`--mode db`)**: parses Drizzle (`pgTable`/`mysqlTable`/`sqliteTable`), Prisma (`schema.prisma`), and SQL (`CREATE TABLE` / `ALTER TABLE ... FOREIGN KEY`) into table blocks with `PK`/`FK` columns and row-to-row FK arrows.
- **In-place updates**: every block keeps a stable `{ path, name }` key so re-running updates existing diagrams without losing your manual layout or linked tasks.
- **Works locally or directly via MCP / Public API**: export JSON with `--out` or push straight to Linqtab with `--push`.

## 2-Minute Quickstart

Requires **Node.js 20+**.

```bash
# 1. Generate a module dependency diagram JSON in your repository
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --out architecture.json

# 2. Generate a database ER diagram JSON
npx github:ed1ct7/linqtab-code-to-diagram --mode db --out db-schema.json
```

To push directly to Linqtab from the CLI:

```bash
export LINQTAB_TOKEN="your_personal_mcp_token"

# Validate first (no changes written on server)
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --dry-run --push

# Create or update the diagram in Linqtab
npx github:ed1ct7/linqtab-code-to-diagram --mode modules --push
```

> On Windows PowerShell: `$env:LINQTAB_TOKEN="your_personal_mcp_token"`

## Connect Your AI Agent to Linqtab (MCP)

### 1. Issue a Personal MCP Token in Linqtab

1. Open **Account Settings** in Linqtab and go to **AI agents**.
2. Enter a token name (for example, `Claude Code`) and select your **organization**.
3. Under **Domains**, ensure **Planning** is enabled (Issues and Documents are enabled by default too).
4. Tick **Allow changes** so the agent can call `draw_diagram` and create/update tasks.
5. Click **Issue** and copy the token right away (it is shown only once).

> Security: never commit your token to `.mcp.json` or git repositories.

### 2. Connect Your Client to `https://linqtab.com/api/mcp`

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

### 3. Install the Agent Skill (Optional)

Copy [`skills/linqtab-architecture/SKILL.md`](./skills/linqtab-architecture/SKILL.md) into your project or agent skills folder (for example `.claude/skills/linqtab-architecture/SKILL.md`). Then ask your agent:

> "Map this repository's architecture into Linqtab and attach open tasks to the matching modules."

The agent will use `list_projects`, `list_diagrams`, `get_diagram`, and `draw_diagram` alongside `npx github:ed1ct7/linqtab-code-to-diagram`.

## CLI Options

| Flag | Default | Description |
|---|---|---|
| `--root <dir>` | `process.cwd()` | Repository root to scan |
| `--mode <modules\|db>` | `modules` | Extraction mode |
| `--config <path>` | `.linqtab-diagram.json` | Optional custom config file |
| `--name <title>` | `Architecture Map` / `DB Schema` | Diagram name (when creating a new diagram) |
| `--diagram-id <id>` | — | Existing diagram ID for in-place update |
| `--module <a,b>` | — | Comma-separated filter by module, directory, or table name |
| `--max-blocks <n>` | `500` | Maximum total blocks (respects `100`/diagram, `500` total) |
| `--out <path>` | — | Write diagram payload JSON to a file |
| `--dry-run` | `false` | Set `dryRun: true` in payload |
| `--push` | `false` | Upload payload to Linqtab |
| `--transport <mcp\|public-api>` | auto | Push via `/api/mcp` or `/api/public/v1` |
| `--product-id <id>` | auto (MCP) | Target project ID (required for Public API or multi-project MCP) |
| `-v, --version` | — | Print version |
| `-h, --help` | — | Show help |

### Environment Variables (`--push`)

| Variable | Description |
|---|---|
| `LINQTAB_URL` | Base Linqtab URL (defaults to `https://linqtab.com`) |
| `LINQTAB_TOKEN` | Personal MCP token (`Authorization: Bearer ...` against `/api/mcp`) |
| `LINQTAB_API_TOKEN` | Public API token with `diagrams:write` scope (`POST /api/public/v1/products/:id/diagrams/import`) |
| `LINQTAB_PRODUCT_ID` | Default project ID |

## Optional Configuration (`.linqtab-diagram.json`)

Place `.linqtab-diagram.json` in your repository root to customize subsystems, scan roots, or exclusions:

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

## Examples & Limits

See ready-to-import examples in [`examples/`](./examples/):
- [`examples/modules-architecture.json`](./examples/modules-architecture.json)
- [`examples/db-schema.json`](./examples/db-schema.json)

The CLI automatically enforces Linqtab's diagram import limits (`100` blocks per diagram, `500` total blocks, max depth `6`, `2000` links, `100` rows per block) and verifies that all links point to valid blocks and rows.

## License

MIT — see [LICENSE](./LICENSE).
