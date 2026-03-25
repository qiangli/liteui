/**
 * LiteUI - A lightweight SQLite notebook
 * Based on franchise (https://github.com/HVF/franchise)
 */

(function () {
    'use strict';

    // ── State ──────────────────────────────────────────────

    const state = {
        connected: false,
        schema: [],
        cells: [],
        nextCellId: 1,
    };

    // ── API ────────────────────────────────────────────────

    async function apiQuery(sql) {
        const resp = await fetch('/api/query', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql }),
        });
        return resp.json();
    }

    async function apiSchema() {
        const resp = await fetch('/api/schema');
        return resp.json();
    }

    async function apiConnect(path) {
        const resp = await fetch('/api/connect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path || '' }),
        });
        return resp.json();
    }

    async function apiUpload(file) {
        const formData = new FormData();
        formData.append('file', file);
        const resp = await fetch('/api/upload', {
            method: 'POST',
            body: formData,
        });
        return resp.json();
    }

    // ── Cell Management ────────────────────────────────────

    function createCell(query) {
        const id = state.nextCellId++;
        const cell = {
            id,
            query: query || '',
            result: null,
            error: null,
            loading: false,
            editor: null,
            element: null,
        };
        state.cells.push(cell);
        renderCell(cell);
        return cell;
    }

    function removeCell(id) {
        const idx = state.cells.findIndex(c => c.id === id);
        if (idx === -1) return;
        const cell = state.cells[idx];
        if (cell.element) {
            cell.element.remove();
        }
        state.cells.splice(idx, 1);
        if (state.cells.length === 0 && state.connected) {
            createCell();
        }
    }

    function cloneCell(id) {
        const cell = state.cells.find(c => c.id === id);
        if (!cell) return;
        createCell(cell.query);
    }

    async function runCell(id) {
        const cell = state.cells.find(c => c.id === id);
        if (!cell) return;

        const query = cell.editor ? cell.editor.getValue() : cell.query;
        if (!query.trim()) return;

        if (!state.connected) {
            showCellError(cell, 'No database connected. Please connect first.');
            return;
        }

        cell.loading = true;
        cell.query = query;
        updateCellUI(cell);

        try {
            const result = await apiQuery(query);
            cell.loading = false;

            if (result.error) {
                cell.error = result.error;
                cell.result = null;
            } else {
                cell.result = result;
                cell.error = null;
                // Refresh schema after modifications
                const upper = query.trim().toUpperCase();
                if (upper.startsWith('CREATE') || upper.startsWith('DROP') ||
                    upper.startsWith('ALTER') || upper.startsWith('INSERT') ||
                    upper.startsWith('UPDATE') || upper.startsWith('DELETE')) {
                    await refreshSchema();
                }
            }
        } catch (err) {
            cell.loading = false;
            cell.error = err.message;
            cell.result = null;
        }

        updateCellUI(cell);
        updateCellFreshness(cell);
    }

    function showCellError(cell, msg) {
        cell.error = msg;
        cell.result = null;
        updateCellUI(cell);
    }

    // ── Cell Rendering ─────────────────────────────────────

    function renderCell(cell) {
        const template = document.getElementById('cell-template');
        const clone = template.content.cloneNode(true);
        const wrap = clone.querySelector('.slice-wrap');
        wrap.dataset.cellId = cell.id;

        // Set up CodeMirror
        const cmContainer = wrap.querySelector('.cm-container');
        const editor = CodeMirror(cmContainer, {
            value: cell.query,
            mode: 'text/x-sqlite',
            theme: 'default',
            lineWrapping: true,
            matchBrackets: true,
            autoCloseBrackets: true,
            highlightSelectionMatches: { trim: true },
            placeholder: state.connected ? 'Type query here, or click a table name below.' : '',
            tabSize: 2,
            indentUnit: 2,
            keyMap: 'sublime',
            extraKeys: {
                'Cmd-Enter': function () { runCell(cell.id); },
                'Ctrl-Enter': function () { runCell(cell.id); },
                'Ctrl-Space': 'autocomplete',
            },
            hintOptions: {
                tables: buildHintTables(),
            },
        });

        editor.on('change', function () {
            cell.query = editor.getValue();
            updateCellFreshness(cell);
        });

        cell.editor = editor;
        cell.element = wrap;

        // Wire up buttons
        wrap.querySelector('.btn-close').addEventListener('click', function () {
            removeCell(cell.id);
        });
        wrap.querySelector('.btn-clone').addEventListener('click', function () {
            cloneCell(cell.id);
        });
        wrap.querySelector('.btn-run').addEventListener('click', function () {
            runCell(cell.id);
        });
        wrap.querySelector('.btn-export-csv').addEventListener('click', function () {
            exportCSV(cell);
        });

        // Schema tokens
        renderSchemaTokens(cell);

        document.getElementById('notebook').appendChild(wrap);

        // Refresh CodeMirror after DOM insertion
        setTimeout(function () { editor.refresh(); }, 0);
    }

    function renderSchemaTokens(cell) {
        const tokensEl = cell.element.querySelector('.schema-tokens');
        tokensEl.innerHTML = '';

        if (!state.connected || state.schema.length === 0) return;

        state.schema.forEach(function (table) {
            const token = document.createElement('span');
            token.className = 'token';
            token.textContent = table.name;
            token.title = table.columns.join(', ');
            token.addEventListener('click', function () {
                const snippet = buildSelectSnippet(table);
                cell.editor.setValue(snippet);
                cell.editor.setCursor(cell.editor.lineCount(), 0);
                cell.editor.focus();
            });
            tokensEl.appendChild(token);
        });

        // Create table token
        const createToken = document.createElement('span');
        createToken.className = 'token create-table';
        createToken.innerHTML = '+ Table';
        createToken.addEventListener('click', function () {
            cell.editor.setValue(
                'DROP TABLE IF EXISTS new_table;\n' +
                'CREATE TABLE new_table (id INTEGER, name TEXT);\n' +
                "INSERT INTO new_table VALUES (1, 'example');"
            );
            cell.editor.setCursor(cell.editor.lineCount(), 0);
            cell.editor.focus();
        });
        tokensEl.appendChild(createToken);
    }

    function buildSelectSnippet(table) {
        const esc = function (id) { return '"' + id.replace(/"/g, '""') + '"'; };
        const tableName = esc(table.name);
        if (table.columns.length < 5) {
            return 'SELECT ' + table.columns.map(esc).join(', ') +
                ' FROM ' + tableName + ' LIMIT 1000';
        }
        return 'SELECT\n' +
            table.columns.map(function (c) { return '    ' + esc(c); }).join(',\n') +
            '\nFROM ' + tableName + '\nLIMIT 1000';
    }

    function updateCellUI(cell) {
        if (!cell.element) return;

        const errorEl = cell.element.querySelector('.error');
        const outputEl = cell.element.querySelector('.output-wrap');
        const runBtn = cell.element.querySelector('.btn-run i');

        // Loading state
        if (cell.loading) {
            runBtn.className = 'fa fa-gear fa-spin';
        } else {
            const hasQuery = (cell.query || '').trim() !== '';
            runBtn.className = 'fa fa-play' + (hasQuery ? ' runnable' : '');
        }

        // Error
        if (cell.error) {
            errorEl.textContent = cell.error;
            errorEl.style.display = '';
            outputEl.style.display = 'none';
        } else {
            errorEl.style.display = 'none';
        }

        // Result
        if (cell.result && cell.result.columns) {
            outputEl.style.display = '';
            renderResultTable(cell);
        } else if (!cell.error) {
            outputEl.style.display = 'none';
        }
    }

    function updateCellFreshness(cell) {
        if (!cell.element) return;
        const slice = cell.element.querySelector('.slice');
        const currentQuery = (cell.editor ? cell.editor.getValue() : cell.query || '').trim();
        const resultQuery = (cell.result && cell.result.query) ? cell.result.query : '';
        // Keep track of what query produced the result
        const fresh = !cell.result ||
            currentQuery === resultQuery.trim() ||
            currentQuery === '' ||
            cell.loading ||
            cell.error;
        slice.classList.toggle('fresh', fresh);
        slice.classList.toggle('stale', !fresh);
    }

    function renderResultTable(cell) {
        const result = cell.result;
        if (!result) return;

        const thead = cell.element.querySelector('.result-table thead tr');
        const tbody = cell.element.querySelector('.result-table tbody');
        const rowCount = cell.element.querySelector('.row-count');

        // Store query for freshness check
        result.query = cell.query;

        thead.innerHTML = '';
        tbody.innerHTML = '';

        result.columns.forEach(function (col) {
            const th = document.createElement('th');
            th.textContent = col;
            thead.appendChild(th);
        });

        const maxRows = 10000;
        const values = result.values || [];
        const displayRows = values.slice(0, maxRows);

        displayRows.forEach(function (row) {
            const tr = document.createElement('tr');
            row.forEach(function (val) {
                const td = document.createElement('td');
                if (val === null || val === undefined) {
                    td.textContent = 'NULL';
                    td.className = 'null-value';
                } else {
                    td.textContent = String(val);
                }
                tr.appendChild(td);
            });
            tbody.appendChild(tr);
        });

        const total = values.length;
        rowCount.textContent = total + ' row' + (total !== 1 ? 's' : '') +
            (total > maxRows ? ' (showing ' + maxRows + ')' : '');
    }

    // ── Export ──────────────────────────────────────────────

    function exportCSV(cell) {
        if (!cell.result || !cell.result.columns) return;

        const escapeCSV = function (val) {
            if (val === null || val === undefined) return '';
            const s = String(val);
            if (s.indexOf(',') !== -1 || s.indexOf('"') !== -1 || s.indexOf('\n') !== -1) {
                return '"' + s.replace(/"/g, '""') + '"';
            }
            return s;
        };

        const lines = [cell.result.columns.map(escapeCSV).join(',')];
        (cell.result.values || []).forEach(function (row) {
            lines.push(row.map(escapeCSV).join(','));
        });

        const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'result.csv';
        a.click();
        URL.revokeObjectURL(a.href);
    }

    // ── Schema & Hints ─────────────────────────────────────

    function buildHintTables() {
        const tables = {};
        state.schema.forEach(function (t) {
            tables[t.name] = t.columns;
        });
        return tables;
    }

    function updateAllEditorHints() {
        const tables = buildHintTables();
        state.cells.forEach(function (cell) {
            if (cell.editor) {
                cell.editor.setOption('hintOptions', { tables: tables });
            }
        });
    }

    function updateAllSchemaTokens() {
        state.cells.forEach(function (cell) {
            renderSchemaTokens(cell);
        });
    }

    async function refreshSchema() {
        try {
            state.schema = await apiSchema();
            updateAllEditorHints();
            updateAllSchemaTokens();
        } catch (err) {
            console.error('Failed to refresh schema:', err);
        }
    }

    // ── Connection ─────────────────────────────────────────

    function setConnected(connected, schema, label) {
        state.connected = connected;
        state.schema = schema || [];

        const connectForm = document.getElementById('connect-form');
        const disconnectForm = document.getElementById('disconnect-form');
        const addCellRow = document.getElementById('add-cell-row');
        const statusEl = document.getElementById('connection-status');

        if (connected) {
            connectForm.style.display = 'none';
            disconnectForm.style.display = '';
            addCellRow.style.display = '';
            statusEl.innerHTML = '<i class="fa fa-check-circle" style="color:#2d7a2d"></i> ' +
                (label || 'Connected');
            updateAllEditorHints();
            updateAllSchemaTokens();
            // Update placeholders
            state.cells.forEach(function (cell) {
                if (cell.editor) {
                    cell.editor.setOption('placeholder',
                        'Type query here, or click a table name below.');
                }
            });
            if (state.cells.length === 0) {
                createCell();
            }
        } else {
            connectForm.style.display = '';
            disconnectForm.style.display = 'none';
            addCellRow.style.display = 'none';
            state.cells.forEach(function (cell) {
                if (cell.editor) {
                    cell.editor.setOption('placeholder', '');
                }
            });
        }
    }

    async function connectBlank() {
        try {
            const result = await apiConnect('');
            if (result.error) {
                alert('Connection failed: ' + result.error);
                return;
            }
            setConnected(true, result.schema, 'In-Memory Database');
        } catch (err) {
            alert('Connection failed: ' + err.message);
        }
    }

    async function connectFile(file) {
        try {
            const result = await apiUpload(file);
            if (result.error) {
                alert('Upload failed: ' + result.error);
                return;
            }
            setConnected(true, result.schema, file.name);
        } catch (err) {
            alert('Upload failed: ' + err.message);
        }
    }

    function disconnect() {
        // Clear all cells
        state.cells.slice().forEach(function (cell) {
            if (cell.element) cell.element.remove();
        });
        state.cells = [];
        state.schema = [];
        setConnected(false);
    }

    // ── Drag & Drop ────────────────────────────────────────

    function setupDragDrop() {
        let dragCounter = 0;
        let overlay = null;

        document.addEventListener('dragenter', function (e) {
            e.preventDefault();
            dragCounter++;
            if (dragCounter === 1) {
                overlay = document.createElement('div');
                overlay.className = 'drop-overlay';
                overlay.textContent = 'Drop file to import';
                document.body.appendChild(overlay);
            }
        });

        document.addEventListener('dragleave', function (e) {
            e.preventDefault();
            dragCounter--;
            if (dragCounter === 0 && overlay) {
                overlay.remove();
                overlay = null;
            }
        });

        document.addEventListener('dragover', function (e) {
            e.preventDefault();
        });

        document.addEventListener('drop', function (e) {
            e.preventDefault();
            dragCounter = 0;
            if (overlay) {
                overlay.remove();
                overlay = null;
            }
            if (e.dataTransfer.files.length > 0) {
                connectFile(e.dataTransfer.files[0]);
            }
        });
    }

    // ── Init ───────────────────────────────────────────────

    function init() {
        // Hide loader, show app
        document.getElementById('loader').style.display = 'none';
        document.getElementById('app').style.display = '';

        // File picker
        const filePicker = document.getElementById('file-picker');
        document.getElementById('btn-browse').addEventListener('click', function () {
            filePicker.click();
        });
        filePicker.addEventListener('change', function () {
            if (filePicker.files.length > 0) {
                connectFile(filePicker.files[0]);
            }
        });

        // Blank database
        document.getElementById('btn-blank').addEventListener('click', connectBlank);

        // Disconnect
        document.getElementById('btn-disconnect').addEventListener('click', disconnect);

        // Add cell
        document.getElementById('btn-add-cell').addEventListener('click', function () {
            createCell();
        });

        // Help toggle
        const helpContent = document.getElementById('help-content');
        document.getElementById('help-toggle').addEventListener('click', function () {
            helpContent.style.display = helpContent.style.display === 'none' ? '' : 'none';
        });

        // Drag and drop
        setupDragDrop();

        // Auto-connect to in-memory database on startup
        connectBlank();
    }

    // Start
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
