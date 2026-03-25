package main

import (
	"database/sql"
	"embed"
	"encoding/csv"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	_ "github.com/mattn/go-sqlite3"
)

//go:embed static
var staticFiles embed.FS

var db *sql.DB

// queryResult represents the result of a SQL query.
type queryResult struct {
	Columns []string        `json:"columns"`
	Values  [][]interface{} `json:"values"`
}

// schemaTable represents a table in the database schema.
type schemaTable struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
}

// execRequest represents a SQL execution request.
type execRequest struct {
	SQL string `json:"sql"`
}

// openDB opens a SQLite database with proper settings.
// For in-memory databases, it limits to 1 connection to avoid each
// connection getting a different in-memory database.
func openDB(dsn string) (*sql.DB, error) {
	d, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, err
	}
	// Critical: for :memory: databases, database/sql's connection pool
	// would create separate in-memory DBs per connection.
	d.SetMaxOpenConns(1)
	if err := d.Ping(); err != nil {
		d.Close()
		return nil, err
	}
	return d, nil
}

func main() {
	addr := flag.String("addr", ":18082", "listen address")
	dbPath := flag.String("db", ":memory:", "SQLite database path")
	flag.Parse()

	var err error
	db, err = openDB(*dbPath)
	if err != nil {
		log.Fatalf("failed to open database: %v", err)
	}
	defer db.Close()

	mux := http.NewServeMux()
	mux.HandleFunc("/api/query", handleQuery)
	mux.HandleFunc("/api/schema", handleSchema)
	mux.HandleFunc("/api/upload", handleUpload)
	mux.HandleFunc("/api/connect", handleConnect)

	// Serve embedded static files
	staticFS, err := fs.Sub(staticFiles, "static")
	if err != nil {
		log.Fatal(err)
	}
	mux.Handle("/", http.FileServer(http.FS(staticFS)))

	host := *addr
	if strings.HasPrefix(host, ":") {
		host = "localhost" + host
	}
	log.Printf("LiteUI listening on http://%s", host)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

func handleQuery(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req execRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	query := strings.TrimSpace(req.SQL)
	if query == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "empty query"})
		return
	}

	// Determine if this is a SELECT-like query or a modification
	upper := strings.ToUpper(query)
	isSelect := strings.HasPrefix(upper, "SELECT") ||
		strings.HasPrefix(upper, "PRAGMA") ||
		strings.HasPrefix(upper, "EXPLAIN") ||
		strings.HasPrefix(upper, "WITH")

	if isSelect {
		result, err := executeQuery(query)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"error": err.Error(),
			})
			return
		}
		writeJSON(w, http.StatusOK, result)
	} else {
		res, err := db.Exec(query)
		if err != nil {
			writeJSON(w, http.StatusOK, map[string]interface{}{
				"error": err.Error(),
			})
			return
		}
		affected, _ := res.RowsAffected()
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"columns": []string{"rows_affected"},
			"values":  [][]interface{}{{affected}},
		})
	}
}

func executeQuery(query string) (*queryResult, error) {
	rows, err := db.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}

	var values [][]interface{}
	for rows.Next() {
		row := make([]interface{}, len(columns))
		ptrs := make([]interface{}, len(columns))
		for i := range row {
			ptrs[i] = &row[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		// Convert []byte to string for JSON serialization
		for i, v := range row {
			if b, ok := v.([]byte); ok {
				row[i] = string(b)
			}
		}
		values = append(values, row)
	}
	if values == nil {
		values = [][]interface{}{}
	}

	return &queryResult{
		Columns: columns,
		Values:  values,
	}, nil
}

func handleSchema(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	tables, err := getSchema()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, tables)
}

func getSchema() ([]schemaTable, error) {
	// Collect table names first, then close the rows before querying columns.
	// This avoids deadlock with SetMaxOpenConns(1).
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
	if err != nil {
		return nil, err
	}

	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return nil, err
		}
		names = append(names, name)
	}
	rows.Close()

	tables := make([]schemaTable, 0, len(names))
	for _, name := range names {
		cols, err := getTableColumns(name)
		if err != nil {
			return nil, err
		}
		tables = append(tables, schemaTable{Name: name, Columns: cols})
	}
	return tables, nil
}

func getTableColumns(table string) ([]string, error) {
	rows, err := db.Query(fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	columns := []string{}
	for rows.Next() {
		var cid int
		var name string
		var colType, dfltValue interface{}
		var notNull, pk int
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &pk); err != nil {
			return nil, err
		}
		columns = append(columns, name)
	}
	return columns, nil
}

func handleConnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	dsn := req.Path
	if dsn == "" {
		dsn = ":memory:"
	}

	newDB, err := openDB(dsn)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}

	// Replace the global db
	old := db
	db = newDB
	if old != nil {
		old.Close()
	}

	schema, err := getSchema()
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"status": "connected",
		"schema": schema,
	})
}

func handleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if err := r.ParseMultipartForm(100 << 20); err != nil { // 100MB limit
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(header.Filename))
	tableName := strings.TrimSuffix(header.Filename, ext)
	// Sanitize table name
	tableName = strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' {
			return r
		}
		return '_'
	}, tableName)

	switch ext {
	case ".csv":
		err = importCSV(file, tableName)
	case ".json", ".jsonl":
		err = importJSON(file, tableName)
	case ".sql":
		err = importSQL(file)
	case ".db", ".sqlite", ".sqlite3":
		err = importSQLiteFile(file)
	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported file type: " + ext})
		return
	}

	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}

	schema, err := getSchema()
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"status": "ok",
		"schema": schema,
	})
}

func importCSV(r io.Reader, tableName string) error {
	reader := csv.NewReader(r)
	reader.LazyQuotes = true
	reader.TrimLeadingSpace = true

	headers, err := reader.Read()
	if err != nil {
		return fmt.Errorf("failed to read CSV headers: %w", err)
	}

	var colDefs []string
	for _, h := range headers {
		colDefs = append(colDefs, fmt.Sprintf("%q TEXT", h))
	}
	dropSQL := fmt.Sprintf("DROP TABLE IF EXISTS %q", tableName)
	createSQL := fmt.Sprintf("CREATE TABLE %q (%s)", tableName, strings.Join(colDefs, ", "))

	if _, err := db.Exec(dropSQL); err != nil {
		return err
	}
	if _, err := db.Exec(createSQL); err != nil {
		return err
	}

	placeholders := make([]string, len(headers))
	for i := range placeholders {
		placeholders[i] = "?"
	}
	insertSQL := fmt.Sprintf("INSERT INTO %q VALUES (%s)", tableName, strings.Join(placeholders, ", "))

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare(insertSQL)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for {
		record, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("failed to read CSV row: %w", err)
		}
		args := make([]interface{}, len(record))
		for i, v := range record {
			args[i] = v
		}
		if _, err := stmt.Exec(args...); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func importJSON(r io.Reader, tableName string) error {
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}

	str := strings.TrimSpace(string(data))
	var records []map[string]interface{}

	if strings.HasPrefix(str, "[") {
		if err := json.Unmarshal([]byte(str), &records); err != nil {
			return fmt.Errorf("failed to parse JSON array: %w", err)
		}
	} else if strings.HasPrefix(str, "{") {
		for _, line := range strings.Split(str, "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var obj map[string]interface{}
			if err := json.Unmarshal([]byte(line), &obj); err != nil {
				continue
			}
			records = append(records, obj)
		}
	}

	if len(records) == 0 {
		return fmt.Errorf("no records found in JSON file")
	}

	keySet := map[string]bool{}
	for _, rec := range records {
		for k := range rec {
			keySet[k] = true
		}
	}
	var keys []string
	for k := range keySet {
		keys = append(keys, k)
	}

	var colDefs []string
	for _, k := range keys {
		colDefs = append(colDefs, fmt.Sprintf("%q TEXT", k))
	}

	if _, err := db.Exec(fmt.Sprintf("DROP TABLE IF EXISTS %q", tableName)); err != nil {
		return err
	}
	if _, err := db.Exec(fmt.Sprintf("CREATE TABLE %q (%s)", tableName, strings.Join(colDefs, ", "))); err != nil {
		return err
	}

	placeholders := make([]string, len(keys))
	quotedKeys := make([]string, len(keys))
	for i, k := range keys {
		placeholders[i] = "?"
		quotedKeys[i] = fmt.Sprintf("%q", k)
	}
	insertSQL := fmt.Sprintf("INSERT INTO %q (%s) VALUES (%s)", tableName, strings.Join(quotedKeys, ", "), strings.Join(placeholders, ", "))

	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	stmt, err := tx.Prepare(insertSQL)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, rec := range records {
		args := make([]interface{}, len(keys))
		for i, k := range keys {
			if v, ok := rec[k]; ok {
				args[i] = fmt.Sprintf("%v", v)
			} else {
				args[i] = nil
			}
		}
		if _, err := stmt.Exec(args...); err != nil {
			return err
		}
	}

	return tx.Commit()
}

func importSQL(r io.Reader) error {
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	_, err = db.Exec(string(data))
	return err
}

func importSQLiteFile(r io.Reader) error {
	tmpFile, err := os.CreateTemp("", "liteui-*.db")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()

	if _, err := io.Copy(tmpFile, r); err != nil {
		tmpFile.Close()
		os.Remove(tmpPath)
		return err
	}
	tmpFile.Close()

	newDB, err := openDB(tmpPath)
	if err != nil {
		os.Remove(tmpPath)
		return err
	}

	old := db
	db = newDB
	if old != nil {
		old.Close()
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(data)
}
