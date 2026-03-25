# LiteUI

A lightweight SQLite notebook — run SQL queries in your browser with a clean, minimal interface.

LiteUI is a Go + vanilla JS rewrite of the SQLite portion of [franchise](https://github.com/HVF/franchise), stripped down to focus exclusively on SQLite. No PostgreSQL, no MySQL — just fast, local SQLite.

## Features

- **SQL Notebook** — Multiple query cells with CodeMirror editor (syntax highlighting, autocomplete, keyboard shortcuts)
- **File Import** — Drag-and-drop or browse for CSV, JSON, JSONL, SQL, and SQLite database files
- **Schema Browser** — Click table names to auto-generate SELECT queries
- **Result Table** — Sortable results with CSV export
- **In-Memory or File-Based** — Start with an empty in-memory database or open an existing `.db` file
- **Single Binary** — Everything (Go server + static assets) compiles into one binary via `go:embed`

## Quick Start

```bash
# Build and run
go build -o liteui .
./liteui

# Or run directly
go run .

# Open in browser
open http://localhost:18082
```

## Usage

```
Usage of liteui:
  -addr string
        listen address (default ":18082")
  -db string
        SQLite database path (default ":memory:")
```

### Examples

```bash
# Start with an existing database
./liteui -db ./mydata.db

# Listen on a different port
./liteui -addr :9090

# Bind to all interfaces
./liteui -addr 0.0.0.0:18082
```

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd-Enter` / `Ctrl-Enter` | Run query |
| `Ctrl-Space` | Autocomplete |

## API

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/query` | POST | Execute SQL query (`{"sql": "..."}`) |
| `/api/schema` | GET | Get database schema |
| `/api/upload` | POST | Upload a file (multipart form, field: `file`) |
| `/api/connect` | POST | Connect to a database (`{"path": "..."}`) |

## Supported File Types

| Type | Extensions |
|------|-----------|
| CSV | `.csv` |
| JSON | `.json`, `.jsonl` |
| SQL | `.sql` |
| SQLite | `.db`, `.sqlite`, `.sqlite3` |

## Credits

LiteUI is based on [**franchise**](https://github.com/HVF/franchise) by [HVF](https://github.com/HVF) — an open-source SQL notebook that supports multiple databases. The UI design, CSS styling, and interaction patterns are derived from franchise's JavaScript/React frontend assets.

- Original project: [https://github.com/HVF/franchise](https://github.com/HVF/franchise)
- License: MIT

## License

MIT
