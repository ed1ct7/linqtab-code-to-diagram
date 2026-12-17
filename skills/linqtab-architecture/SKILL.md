---
name: linqtab-architecture
description: Scan a repository's modules and database schemas with linqtab-code-to-diagram, upload or update live interactive diagrams in Linqtab via MCP (draw_diagram), and link tasks to architecture blocks.
---

# Linqtab Architecture Mapping Skill

Use this skill when the user wants to map a codebase or database schema into Linqtab, refresh an existing diagram in-place, or work with tasks attached to architecture blocks.

## Prerequisites

1. **Verify Linqtab MCP connection** by calling `list_projects` (or ask the user to connect `https://linqtab.com/api/mcp` with a personal MCP token that has **Planning** enabled and **Allow changes** ticked).
2. **Never store or commit tokens** into repository files such as `.mcp.json`.

## Workflow

### 1. Inspect existing diagrams in the project

Call `list_projects` to get the target `productId`, then call `list_diagrams` for that project:
- If a diagram like `"Architecture Map"` or `"DB Schema"` already exists, note its `diagramId` so you can update it **in-place** (preserving manual layout, descriptions, and linked issues).
- If none exists, omit `diagramId` and pass a clear `name`.

### 2. Extract the repository structure locally (zero-token scan)

Run `linqtab-code-to-diagram` locally from the repository root so no raw source code leaves the machine:

```bash
# Module & dependency architecture (TS/JS, Python, Go, Rust, C#, GDScript)
npx -y github:ed1ct7/linqtab-code-to-diagram --mode modules --out .linqtab-modules.json

# Database schema (Drizzle, Prisma, SQL)
npx -y github:ed1ct7/linqtab-code-to-diagram --mode db --out .linqtab-db.json
```

Optional flags:
- `--root <dir>` — scan a subdirectory or separate repo.
- `--module <a,b>` — focus on specific modules, packages, or tables.
- `--diagram-id <id>` — embed `diagramId` for in-place update.
- `--config <path>` — load custom `subsystems`, `roots`, `exclude`, or `dbPaths` from `.linqtab-diagram.json`.

### 3. Review and enrich the generated JSON

Before uploading:
1. Check block counts against Linqtab limits (max `100` blocks per diagram, `500` total, depth `6`, `2000` links, `100` rows per block).
2. Improve `title` or `description` on top-level containers if the user asked for domain-specific context.
3. Keep `source.path` and `source.name` intact — Linqtab uses `{ path, name }` to match existing blocks on subsequent updates.
4. If the user wants tasks linked to specific blocks, attach `issueIds: [<id>, ...]` on those blocks (or link them afterwards).

### 4. Validate with `dryRun`, then push

First call the MCP tool `draw_diagram` with `dryRun: true` (and `productId`, plus `diagramId` if updating):
- Inspect the returned counts (`created`, `matched`, `missing`, warnings).
- Fix any validation issue or missing `typeKey` / `setKey` (use `get_diagram_catalog` if you want to verify available block types and link kinds).

Once `dryRun` succeeds, call `draw_diagram` with `dryRun: false` (or omit `dryRun`).

Alternatively, push directly from CLI when `LINQTAB_TOKEN` is set in the shell environment:

```bash
LINQTAB_TOKEN=<token> npx -y github:ed1ct7/linqtab-code-to-diagram --mode modules --dry-run --push
LINQTAB_TOKEN=<token> npx -y github:ed1ct7/linqtab-code-to-diagram --mode modules --push
```

### 5. Clean up temporary JSON files & verify

- Remove temporary `.linqtab-modules.json` / `.linqtab-db.json` files if they are not meant to be committed.
- Call `get_diagram` on the created/updated `diagramId` to confirm blocks, links, and any attached issues (`includeBindings: true`) are visible.
