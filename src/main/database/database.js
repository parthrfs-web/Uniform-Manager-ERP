const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");

const createEmployees = require("./employees");
const createReviews = require("./reviews");
const createImports = require("./imports");
const createPolicies = require("./policies");
const createInventory = require("./inventory");
const createReports = require("./reports");
const createAudit = require("./audit");
const createAnalytics = require("./analytics");

const ignoredIssueItemSignals = [
  "month", "year", "date", "sr no", "serial", "reg no", "register", "total qty", "total quantity",
  "amount", "rate", "price", "total", "value", "deduction", "salary", "payroll", "attendance",
  "days", "bank", "account", "ifsc", "uan", "esi", "pf",
];

function normalizeLabel(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isIgnoredIssueItemName(value) {
  const label = normalizeLabel(value);
  if (!label) return true;
  return ignoredIssueItemSignals.some((signal) => {
    const cleanSignal = normalizeLabel(signal);
    if (!cleanSignal) return false;
    return label === cleanSignal || label.startsWith(`${cleanSignal} `) || label.endsWith(` ${cleanSignal}`) || label.includes(` ${cleanSignal} `);
  });
}

function classifyReviewReason(reason) {
  const text = normalizeLabel(reason);
  if (text.includes("entitlement exceeded") || text.includes("combined annual and unit entitlement")) return "Excess Entitlement";
  if (text.includes("no entitlement policy") || text.includes("no annual entitlement policy")) return "Missing Policy";
  if (text.includes("incomplete")) return "Incomplete Employee Data";
  return "Other";
}

const APP_SCHEMA = {
  employees: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "employee_code TEXT NOT NULL",
    "imported_employee_code TEXT",
    "employee_name TEXT NOT NULL",
    "father_name TEXT",
    "unit TEXT",
    "godown TEXT",
    "mobile_number TEXT",
    "designation TEXT",
    "status TEXT DEFAULT 'Active'",
    "created_at TEXT",
    "updated_at TEXT"
  ],
  employee_code_aliases: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "alias_code TEXT NOT NULL",
    "employee_id INTEGER NOT NULL",
    "created_at TEXT NOT NULL"
  ],
  employee_identity_reviews: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_key TEXT NOT NULL",
    "incoming_code TEXT",
    "candidate_employee_ids TEXT NOT NULL",
    "incoming_payload TEXT NOT NULL",
    "import_id INTEGER",
    "status TEXT NOT NULL DEFAULT 'Pending'",
    "resolution TEXT",
    "reason TEXT",
    "created_at TEXT NOT NULL",
    "resolved_at TEXT"
  ],
  unit_policies: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "unit TEXT NOT NULL",
    "item_name TEXT NOT NULL",
    "yearly_entitlement INTEGER NOT NULL DEFAULT 0",
    "item_cost REAL NOT NULL DEFAULT 0"
  ],
  annual_policies: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "item_name TEXT NOT NULL",
    "financial_year INTEGER NOT NULL",
    "allowed_quantity INTEGER NOT NULL DEFAULT 0",
    "status TEXT DEFAULT 'Active'",
    "created_at TEXT",
    "updated_at TEXT"
  ],
  actual_item_prices: [
    "item_name TEXT PRIMARY KEY COLLATE NOCASE",
    "actual_price REAL NOT NULL CHECK(actual_price >= 0)",
    "created_at TEXT NOT NULL",
    "updated_at TEXT NOT NULL"
  ],
  deleted_actual_item_prices: [
    "item_name TEXT PRIMARY KEY COLLATE NOCASE",
    "deleted_at TEXT NOT NULL"
  ],
  app_settings: [
    "setting_key TEXT PRIMARY KEY",
    "setting_value TEXT NOT NULL",
    "updated_at TEXT NOT NULL"
  ],
  entitlement_classification_history: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "uniform_issue_id INTEGER NOT NULL",
    "calculation_mode TEXT NOT NULL",
    "entitlement_consumed REAL NOT NULL DEFAULT 0",
    "excess_generated REAL NOT NULL DEFAULT 0",
    "recorded_at TEXT NOT NULL"
  ],
  uniform_items: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "item_code TEXT NOT NULL UNIQUE",
    "item_name TEXT NOT NULL",
    "category TEXT",
    "size TEXT",
    "cost REAL NOT NULL DEFAULT 0",
    "available_stock REAL NOT NULL DEFAULT 0",
    "minimum_stock REAL NOT NULL DEFAULT 0",
    "status TEXT NOT NULL DEFAULT 'Active'",
    "created_at TEXT",
    "updated_at TEXT"
  ],
  stock_movements: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "item_code TEXT NOT NULL",
    "item_name TEXT NOT NULL",
    "movement_type TEXT NOT NULL",
    "quantity REAL NOT NULL",
    "reference_type TEXT",
    "reference_id INTEGER",
    "notes TEXT",
    "created_at TEXT"
  ],
  imports: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "file_name TEXT NOT NULL",
    "file_path TEXT NOT NULL",
    "selected_sheet TEXT NOT NULL",
    "import_hash TEXT UNIQUE",
    "imported_at TEXT NOT NULL",
    "total_rows INTEGER NOT NULL",
    "inserted_count INTEGER NOT NULL",
    "updated_count INTEGER NOT NULL",
    "skipped_count INTEGER NOT NULL",
    "failed_count INTEGER DEFAULT 0",
    "duplicate_count INTEGER DEFAULT 0",
    "validation_errors TEXT",
    "detected_items TEXT NOT NULL DEFAULT '[]'",
    "generated_reviews INTEGER DEFAULT 0",
    "duration_ms INTEGER DEFAULT 0",
    "status TEXT DEFAULT 'Completed'"
  ],
  uniform_issues: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "import_id INTEGER",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "godown TEXT",
    "item_name TEXT NOT NULL",
    "quantity REAL NOT NULL DEFAULT 0",
    "issue_month INTEGER",
    "issue_year INTEGER",
    "issue_period_label TEXT",
    "remarks TEXT",
    "source_sheet TEXT NOT NULL",
    "source_row INTEGER NOT NULL",
    "issued_at TEXT NOT NULL",
    "entitlement_consumed REAL NOT NULL DEFAULT 0",
    "excess_generated REAL NOT NULL DEFAULT 0"
  ],
  review_queue: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "item_name TEXT",
    "issue_month INTEGER",
    "issue_year INTEGER",
    "issue_period_label TEXT",
    "issued_qty REAL NOT NULL DEFAULT 0",
    "allowed_qty REAL",
    "excess_qty REAL NOT NULL DEFAULT 0",
    "item_cost REAL NOT NULL DEFAULT 0",
    "estimated_amount REAL NOT NULL DEFAULT 0",
    "reason TEXT NOT NULL",
    "status TEXT NOT NULL DEFAULT 'Pending'",
    "remarks TEXT",
    "created_at TEXT NOT NULL",
    "decided_at TEXT"
  ],
  review_queue_items: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_queue_id INTEGER NOT NULL",
    "uniform_issue_id INTEGER NOT NULL",
    "employee_code TEXT NOT NULL",
    "item_name TEXT NOT NULL",
    "issue_date TEXT",
    "quantity REAL NOT NULL DEFAULT 0",
    "decision TEXT NOT NULL DEFAULT 'Pending'",
    "remarks TEXT",
    "reviewed_by TEXT",
    "reviewed_at TEXT",
    "created_at TEXT NOT NULL",
    "is_active INTEGER DEFAULT 1",
    "is_corrected INTEGER DEFAULT 0",
    "deducted_quantity REAL NOT NULL DEFAULT 0",
    "waived_quantity REAL NOT NULL DEFAULT 0",
    "held_quantity REAL NOT NULL DEFAULT 0",
    "FOREIGN KEY(review_queue_id) REFERENCES review_queue(id) ON DELETE CASCADE"
  ],
  review_hold_events: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_queue_item_id INTEGER NOT NULL",
    "review_id INTEGER NOT NULL",
    "uniform_issue_id INTEGER",
    "employee_code TEXT NOT NULL",
    "item_name TEXT NOT NULL",
    "event_type TEXT NOT NULL",
    "quantity REAL NOT NULL DEFAULT 0",
    "decision TEXT",
    "reason TEXT",
    "actor TEXT",
    "related_event_id INTEGER",
    "due_month INTEGER",
    "due_year INTEGER",
    "created_at TEXT NOT NULL"
  ],
  payroll_batches: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "archive_number TEXT NOT NULL DEFAULT ''",
    "payroll_month TEXT NOT NULL",
    "generated_by TEXT NOT NULL",
    "total_recovery_amount REAL DEFAULT 0",
    "created_at TEXT NOT NULL"
  ],
  payroll_batch_records: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "archive_id INTEGER NOT NULL DEFAULT 0",
    "record_type TEXT NOT NULL",
    "employee_code TEXT",
    "employee_name TEXT",
    "item_name TEXT",
    "quantity REAL NOT NULL DEFAULT 0",
    "rate REAL NOT NULL DEFAULT 0",
    "amount REAL NOT NULL DEFAULT 0",
    "remarks TEXT",
    "FOREIGN KEY(archive_id) REFERENCES payroll_batches(id) ON DELETE CASCADE"
  ],
  salary_deductions: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_id INTEGER",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "issue_month INTEGER",
    "issue_year INTEGER",
    "issue_period_label TEXT",
    "amount REAL NOT NULL DEFAULT 0",
    "reason TEXT NOT NULL",
    "status TEXT NOT NULL DEFAULT 'Pending Payroll'",
    "pdf_path TEXT",
    "created_at TEXT NOT NULL",
    "exported_at TEXT",
    "approved_by TEXT",
    "approval_date TEXT",
    "remarks TEXT",
    "is_active INTEGER DEFAULT 1"
  ],
  waive_records: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_id INTEGER",
    "quantity REAL NOT NULL DEFAULT 0",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "reason TEXT NOT NULL",
    "remarks TEXT",
    "approved_by TEXT",
    "created_at TEXT NOT NULL",
    "is_active INTEGER DEFAULT 1"
  ],
  review_decisions: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_id INTEGER NOT NULL",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "decision TEXT NOT NULL",
    "reason TEXT",
    "approved_by TEXT",
    "remarks TEXT",
    "created_at TEXT NOT NULL",
    "is_active INTEGER DEFAULT 1"
  ],
  recovery_records: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "employee_code TEXT NOT NULL",
    "employee_name TEXT NOT NULL",
    "unit TEXT",
    "item_name TEXT NOT NULL",
    "quantity REAL NOT NULL DEFAULT 0",
    "recovery_type TEXT NOT NULL DEFAULT 'Return'",
    "condition_note TEXT",
    "created_at TEXT NOT NULL"
  ],
  corrections: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "review_queue_item_id INTEGER NOT NULL",
    "old_decision TEXT NOT NULL",
    "new_decision TEXT NOT NULL",
    "reason TEXT NOT NULL",
    "corrected_by TEXT",
    "created_at TEXT NOT NULL",
    "old_quantity REAL",
    "new_quantity REAL"
  ],
  audit_log: [
    "id INTEGER PRIMARY KEY AUTOINCREMENT",
    "action TEXT NOT NULL",
    "details TEXT NOT NULL",
    "entity_type TEXT",
    "entity_id TEXT",
    "old_value TEXT",
    "new_value TEXT",
    "result TEXT DEFAULT 'Success'",
    "remarks TEXT",
    "created_at TEXT NOT NULL"
  ]
};

async function createDatabase(userDataPath) {
  const SQL = await initSqlJs();
  const dbPath = path.join(userDataPath, "uniform-manager.sqlite");
  fs.mkdirSync(userDataPath, { recursive: true });
  const isNewDatabase = !fs.existsSync(dbPath);

  const db = isNewDatabase
    ? new SQL.Database()
    : new SQL.Database(fs.readFileSync(dbPath));

  db.run("PRAGMA foreign_keys = ON;");

  function save() {
    fs.writeFileSync(dbPath, Buffer.from(db.export()));
  }

  function now() {
    return new Date().toISOString();
  }

  function scalar(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const value = stmt.step() ? Object.values(stmt.getAsObject())[0] : 0;
    stmt.free();
    return value;
  }

  function all(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  function audit(action, details, extended = {}) {
    const stringify = (value) => {
      if (value === undefined || value === null) return null;
      return typeof value === "string" ? value : JSON.stringify(value);
    };
    db.run(
      `INSERT INTO audit_log (
        action, details, entity_type, entity_id, old_value, new_value, result, remarks, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        action,
        details,
        extended.entityType || extended.entity_type || null,
        extended.entityId || extended.entity_id || null,
        stringify(extended.oldValue ?? extended.old_value),
        stringify(extended.newValue ?? extended.new_value),
        extended.result || "Success",
        extended.remarks || null,
        now(),
      ]
    );
  }

  function syncSchema() {
    db.run("BEGIN TRANSACTION");
    try {
      const empCols = all(`PRAGMA table_info(employees)`).map(r => r.name);
      if (empCols.includes("employee_code") && !empCols.includes("id")) {
          db.run("ALTER TABLE employees RENAME TO _employees_old");
          db.run(`CREATE TABLE employees (id INTEGER PRIMARY KEY AUTOINCREMENT, employee_code TEXT NOT NULL, imported_employee_code TEXT, employee_name TEXT NOT NULL, father_name TEXT, unit TEXT, godown TEXT, mobile_number TEXT, designation TEXT, status TEXT DEFAULT 'Active', created_at TEXT, updated_at TEXT)`);
          db.run(`INSERT INTO employees (employee_code, imported_employee_code, employee_name, father_name, unit, godown, mobile_number, designation, status, created_at, updated_at) SELECT employee_code, '', employee_name, father_name, unit, godown, mobile_number, designation, status, created_at, updated_at FROM _employees_old`);
          db.run("DROP TABLE _employees_old");
      }

      for (const [tableName, columns] of Object.entries(APP_SCHEMA)) {
        const colDefs = columns.join(", ");
        db.run(`CREATE TABLE IF NOT EXISTS ${tableName} (${colDefs})`);
      }

      for (const [tableName, columns] of Object.entries(APP_SCHEMA)) {
        const existingCols = all(`PRAGMA table_info(${tableName})`).map(r => r.name);
        for (const colDef of columns) {
          const match = colDef.match(/^([A-Za-z0-9_]+)/);
          if (match) {
            const colName = match[1];
            if (!["UNIQUE", "PRIMARY", "FOREIGN", "CHECK"].includes(colName.toUpperCase())) {
              if (!existingCols.includes(colName)) {
                db.run(`ALTER TABLE ${tableName} ADD COLUMN ${colDef}`);
                if (existingCols.length > 0 && tableName !== "audit_log") {
                  db.run("INSERT INTO audit_log (action, details, created_at) VALUES (?, ?, ?)", 
                    ["Schema Migrated", `Added missing column '${colName}' to table '${tableName}'`, now()]
                  );
                }
              }
            }
          }
        }
      }

      // Backfill historical all-or-nothing decisions into quantity allocations once.
      db.run(`UPDATE review_queue_items
        SET deducted_quantity = CASE WHEN decision = 'Deduct' THEN quantity ELSE 0 END,
            waived_quantity = CASE WHEN decision = 'Waive' THEN quantity ELSE 0 END,
            held_quantity = CASE WHEN decision = 'Hold' THEN quantity ELSE 0 END
        WHERE COALESCE(deducted_quantity, 0) = 0
          AND COALESCE(waived_quantity, 0) = 0
          AND COALESCE(held_quantity, 0) = 0
          AND decision IN ('Deduct', 'Waive', 'Hold')`);
      db.run(`UPDATE waive_records
        SET quantity = COALESCE((SELECT SUM(waived_quantity) FROM review_queue_items WHERE review_queue_id = waive_records.review_id AND COALESCE(is_active, 1) = 1), quantity)
        WHERE COALESCE(quantity, 0) = 0`);

      const archiveRecordCols = all(`PRAGMA table_info(payroll_batch_records)`).map(r => r.name);
      const legacyArchiveIdCol = ["batch", "id"].join("_");
      if (archiveRecordCols.includes(legacyArchiveIdCol) && archiveRecordCols.includes("archive_id")) {
        db.run(`UPDATE payroll_batch_records SET archive_id = ${legacyArchiveIdCol} WHERE COALESCE(archive_id, 0) = 0`);
      }

      db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_unit_item ON unit_policies(unit, item_name)");
      db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_annual_policy_item_fy ON annual_policies(lower(item_name), financial_year)");
      db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_actual_item_price_name ON actual_item_prices(lower(item_name))");
      db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_alias_code ON employee_code_aliases(upper(trim(alias_code)))");
      db.run("CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_identity_pending_key ON employee_identity_reviews(review_key) WHERE status = 'Pending'");
      // Keep independent Actual Price rows for every detected catalog item.
      // INSERT OR IGNORE preserves any previously configured value.
      const detectedPriceItems = `
        SELECT TRIM(item_name) AS item_name FROM uniform_items
        UNION SELECT TRIM(item_name) AS item_name FROM uniform_issues
        UNION SELECT TRIM(item_name) AS item_name FROM unit_policies
        UNION SELECT TRIM(item_name) AS item_name FROM annual_policies
      `;
      db.run(`INSERT OR IGNORE INTO actual_item_prices (item_name, actual_price, created_at, updated_at)
        SELECT MIN(detected.item_name), 0, '${now().replace(/'/g, "''")}', '${now().replace(/'/g, "''")}'
        FROM (${detectedPriceItems}) detected
        WHERE TRIM(COALESCE(detected.item_name, '')) <> ''
          AND NOT EXISTS (SELECT 1 FROM deleted_actual_item_prices d WHERE lower(trim(d.item_name)) = lower(trim(detected.item_name)))
        GROUP BY lower(TRIM(detected.item_name))`);
      // New item master, issue-import, or policy records receive a zero default
      // unless a price already exists for that item (including case variants).
      for (const [triggerName, tableName] of [
        ['actual_price_default_uniform_item', 'uniform_items'],
        ['actual_price_default_uniform_issue', 'uniform_issues'],
        ['actual_price_default_unit_policy', 'unit_policies'],
        ['actual_price_default_annual_policy', 'annual_policies'],
      ]) {
        // Replace earlier versions so the deletion marker is honored after
        // upgrading an existing local database as well as on fresh installs.
        db.run(`DROP TRIGGER IF EXISTS ${triggerName}`);
        db.run(`CREATE TRIGGER ${triggerName} AFTER INSERT ON ${tableName}
          WHEN TRIM(COALESCE(NEW.item_name, '')) <> ''
            AND NOT EXISTS (SELECT 1 FROM deleted_actual_item_prices d WHERE lower(trim(d.item_name)) = lower(trim(NEW.item_name)))
          BEGIN
            INSERT OR IGNORE INTO actual_item_prices (item_name, actual_price, created_at, updated_at)
            VALUES (TRIM(NEW.item_name), 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
          END`);
      }
      db.run("CREATE INDEX IF NOT EXISTS idx_review_hold_child ON review_hold_events(review_queue_item_id, id)");
      db.run("CREATE INDEX IF NOT EXISTS idx_review_hold_issue ON review_hold_events(uniform_issue_id, id)");
      db.run("CREATE INDEX IF NOT EXISTS idx_review_hold_due ON review_hold_events(event_type, due_year, due_month)");

      const legacyHeldRows = all(`SELECT rqi.*, rq.id AS parent_review_id,
          NOT EXISTS (SELECT 1 FROM review_hold_events h WHERE h.review_queue_item_id = rqi.id AND h.event_type IN ('Held', 'Held Again')) AS needs_hold_event
        FROM review_queue_items rqi JOIN review_queue rq ON rq.id = rqi.review_queue_id
        WHERE COALESCE(rqi.is_active, 1) = 1 AND COALESCE(rqi.held_quantity, 0) > 0`)
        .filter((row) => Number(row.needs_hold_event) === 1);
      for (const row of legacyHeldRows) {
        const heldAt = row.reviewed_at || row.created_at;
        const parsed = new Date(heldAt);
        if (!heldAt || Number.isNaN(parsed.getTime())) {
          console.warn(`Preserved legacy held quantity without scheduling it because review item #${row.id} has no valid hold timestamp.`);
          continue;
        }
        const dueBase = parsed;
        const dueDate = new Date(dueBase.getFullYear(), dueBase.getMonth() + 1, 1);
        db.run(`INSERT INTO review_hold_events
          (review_queue_item_id, review_id, uniform_issue_id, employee_code, item_name, event_type, quantity, reason, actor, due_month, due_year, created_at)
          VALUES (?, ?, ?, ?, ?, 'Held', ?, ?, ?, ?, ?, ?)`,
          [row.id, row.review_queue_id, row.uniform_issue_id, row.employee_code, row.item_name, Number(row.held_quantity), row.remarks || 'Migrated existing hold', row.reviewed_by || 'System Migration', dueDate.getMonth() + 1, dueDate.getFullYear(), heldAt]);
      }
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      console.error("Database schema sync failed:", error);
      throw error;
    }
  }

  syncSchema();
  if (isNewDatabase) seedDefaults();
  save();

  function seedDefaults() {
    const count = scalar("SELECT COUNT(*) FROM unit_policies");
    if (count > 0) return;
    const defaults = [
      ["Reliance", "Shirt", 2, 400],
      ["Reliance", "Pant", 2, 450],
      ["Reliance", "Shoes", 1, 1200],
      ["Reliance", "Helmet", 1, 350],
      ["AMNS", "Shirt", 2, 380],
      ["AMNS", "Pant", 2, 430],
      ["MRF", "Shirt", 1, 400],
      ["MRF", "Pant", 1, 450],
    ];
    const stmt = db.prepare("INSERT INTO unit_policies (unit, item_name, yearly_entitlement, item_cost) VALUES (?, ?, ?, ?)");
    defaults.forEach((row) => stmt.run(row));
    stmt.free();
    audit("Seed Defaults", "Default editable entitlement policies created.");
    seedItemsFromPolicies(defaults);
  }

  function seedItemsFromPolicies(defaults) {
    const itemCount = scalar("SELECT COUNT(*) FROM uniform_items");
    if (itemCount > 0) return;
    const seen = new Set();
    const stmt = db.prepare(
      `INSERT INTO uniform_items (
        item_code, item_name, category, size, cost, available_stock, minimum_stock, status, created_at, updated_at
      ) VALUES (?, ?, 'Uniform', '', ?, 0, 0, 'Active', ?, ?)`
    );
    defaults.forEach(([, itemName, , cost]) => {
      if (seen.has(itemName)) return;
      seen.add(itemName);
      const code = itemName.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
      stmt.run([code, itemName, cost, now(), now()]);
    });
    stmt.free();
  }

  function purgeInvalidImportedIssueItems() {
    const badItemNames = all("SELECT DISTINCT item_name FROM uniform_issues")
      .map((row) => row.item_name)
      .filter(isIgnoredIssueItemName);
    if (!badItemNames.length) return;

    db.run("BEGIN TRANSACTION");
    try {
      badItemNames.forEach((itemName) => {
        db.run("DELETE FROM uniform_issues WHERE lower(item_name) = lower(?)", [itemName]);
        db.run("DELETE FROM stock_movements WHERE lower(item_name) = lower(?)", [itemName]);
        db.run("DELETE FROM uniform_items WHERE lower(item_name) = lower(?)", [itemName]);
      });
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
    audit("Invalid Issue Columns Purged", `Removed non-item columns: ${badItemNames.join(", ")}.`);
  }

  function purgeZeroQuantityIssues() {
    const zeroCount = scalar("SELECT COUNT(*) FROM uniform_issues WHERE quantity <= 0");
    if (!zeroCount) return;
    db.run("DELETE FROM uniform_issues WHERE quantity <= 0");
    audit("Zero Quantity Issue Rows Purged", `Removed ${zeroCount} zero-quantity distribution rows.`);
  }

  // Kept as a compatibility helper for callers from older renderer builds.
  // A missing unit/item policy is not evidence of a zero allowance.
  function ensureDefaultPoliciesForIssueRows() { return 0; }

  function extractAmount(text) {
    const match = String(text || "").match(/(?:Rs\.?|INR|Amount)\s*[:.-]?\s*([0-9]+(?:\.[0-9]+)?)/i);
    return match ? Number(match[1]) : 0;
  }

  function writeTextPdf(filePath, lines) {
    const pageLineCount = 46;
    const pages = [];
    for (let index = 0; index < lines.length; index += pageLineCount) {
      pages.push(lines.slice(index, index + pageLineCount));
    }
    const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
    const pageRefs = pages.map((_, index) => `${3 + (index * 2)} 0 R`).join(" ");
    objects.push(`<< /Type /Pages /Kids [${pageRefs}] /Count ${pages.length} >>`);
    pages.forEach((pageLines, pageIndex) => {
      const pageObjectId = 3 + (pageIndex * 2);
      const contentObjectId = pageObjectId + 1;
      const escaped = pageLines.map((line) => String(line).replace(/[\\()]/g, "\\$&"));
      const textCommands = escaped
        .map((line, lineIndex) => `BT /F1 10 Tf 42 ${800 - (lineIndex * 16)} Td (${line}) Tj ET`)
        .join("\n");
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${3 + (pages.length * 2)} 0 R >> >> /Contents ${contentObjectId} 0 R >>`
      );
      objects.push(`<< /Length ${Buffer.byteLength(textCommands, "utf8")} >>\nstream\n${textCommands}\nendstream`);
    });
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(Buffer.byteLength(pdf, "utf8"));
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = Buffer.byteLength(pdf, "utf8");
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    offsets.slice(1).forEach((offset) => {
      pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    });
    pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    fs.writeFileSync(filePath, pdf);
  }

  function fitText(value, width) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    return text.length > width ? `${text.slice(0, Math.max(0, width - 3))}...` : text.padEnd(width, " ");
  }

  function money(value) {
    return `Rs. ${Number(value || 0).toFixed(2)}`;
  }

  function generateDeductionPdf(review, deduction, approvedBy, reason, remarks) {
    const reportDir = path.join(userDataPath, "deduction-reports");
    fs.mkdirSync(reportDir, { recursive: true });
    const safeCode = String(review.employee_code || "employee").replace(/[^a-z0-9_-]+/gi, "-");
    const filePath = path.join(reportDir, `deduction-${safeCode}-${Date.now()}.pdf`);
    const employee = all("SELECT * FROM employees WHERE employee_code = ? LIMIT 1", [review.employee_code])[0] || {};
    const issueHistory = all(
      `SELECT
         COALESCE(issue_period_label, '') AS period,
         issue_month,
         issue_year,
         item_name,
         SUM(quantity) AS issued_qty,
         MIN(source_row) AS first_row
        FROM uniform_issues
        WHERE employee_code = ? AND quantity > 0
        GROUP BY COALESCE(issue_period_label, ''), COALESCE(issue_month, 0), COALESCE(issue_year, 0), item_name
        ORDER BY COALESCE(issue_year, 9999), COALESCE(issue_month, 99), first_row, item_name`,
      [review.employee_code]
    );
    const currentPeriod = review.issue_period_label || (review.issue_month && review.issue_year ? `${review.issue_month}/${review.issue_year}` : "");
    const totalAmount = Number(deduction.amount || 0);

    const excessQty = Number(review.excess_qty || 0);
    const itemCost = excessQty > 0 ? totalAmount / excessQty : Number(review.item_cost || 0);
    
    const createdAt = deduction.created_at || new Date().toISOString();
    
    const detailRows = [
      [
        fitText(review.item_name || "Uniform Item", 24),
        fitText(Number(review.issued_qty || 0), 8),
        fitText(review.allowed_qty === null || review.allowed_qty === undefined ? "NoPolicy" : Number(review.allowed_qty || 0), 8),
        fitText(excessQty, 8),
        fitText(money(itemCost), 12),
        fitText(money(totalAmount), 12),
      ].join("  "),
    ];
    const historyRows = issueHistory.slice(0, 18).map((issue) => {
      const period = issue.period || (issue.issue_month && issue.issue_year ? `${issue.issue_month}/${issue.issue_year}` : "No period");
      return `${fitText(period, 12)}  ${fitText(issue.item_name, 28)}  Qty ${Number(issue.issued_qty || 0)}`;
    });
    if (issueHistory.length > historyRows.length) {
      historyRows.push(`... ${issueHistory.length - historyRows.length} more history rows available in Distribution Register`);
    }
    const lines = [
      "UNIFORM MANAGER",
      "SALARY DEDUCTION REPORT",
      "==============================================================",
      `Report No : DED-${deduction.id}                        Review ID : ${review.id}`,
      `Generated : ${createdAt}`,
      `Period    : ${currentPeriod || "-"}`,
      "",
      "EMPLOYEE DETAILS",
      "--------------------------------------------------------------",
      `Code        : ${review.employee_code}`,
      `Name        : ${review.employee_name}`,
      `Father Name : ${employee.father_name || "-"}`,
      `Unit        : ${review.unit || "-"}`,
      `Godown      : ${employee.godown || "-"}`,
      `Mobile      : ${employee.mobile_number || "-"}`,
      `Designation : ${employee.designation || "-"}`,
      "",
      "APPROVAL DETAILS",
      "--------------------------------------------------------------",
      `Deduction Date : ${createdAt}`,
      `Approved By    : ${approvedBy}`,
      `Reason         : ${reason || "-"}`,
      `Remarks        : ${remarks || "-"}`,
      "",
      "ITEM-WISE DEDUCTION BREAKDOWN",
      "--------------------------------------------------------------",
      `${fitText("Item", 24)}  ${fitText("Issued", 8)}  ${fitText("Allowed", 8)}  ${fitText("Excess", 8)}  ${fitText("Rate", 12)}  ${fitText("Amount", 12)}`,
      `${"-".repeat(24)}  ${"-".repeat(8)}  ${"-".repeat(8)}  ${"-".repeat(8)}  ${"-".repeat(12)}  ${"-".repeat(12)}`,
      ...detailRows,
      "",
      `TOTAL DEDUCTION AMOUNT: ${money(totalAmount)}`,
      "",
      "EMPLOYEE UNIFORM ISSUE HISTORY",
      "--------------------------------------------------------------",
      ...(historyRows.length ? historyRows : ["No imported issue history found for this employee."]),
      "",
      "PAYROLL NOTE",
      "--------------------------------------------------------------",
      "This report was generated locally by Uniform Manager for salary deduction processing.",
      "Keep this report with payroll records and the employee review decision.",
      "",
      "Prepared By: ____________________      Checked By: ____________________",
      "",
      "Employee Signature: ______________      Payroll Signature: ______________",
    ];
    writeTextPdf(filePath, lines);
    return filePath;
  }

  purgeInvalidImportedIssueItems();
  purgeZeroQuantityIssues();
  // Missing unit/item policies must remain missing: a synthetic zero row
  // would turn an unknown allowance into a confirmed zero-allowance policy.

  const moduleContext = { db, dbPath, scalar, all, save, audit, now, normalizeLabel, isIgnoredIssueItemName, classifyReviewReason, ensureDefaultPoliciesForIssueRows, extractAmount, generateDeductionPdf };

  const employeeModule = createEmployees(moduleContext);
  const reviewModule = createReviews(moduleContext);
  moduleContext.reopenDueHeldReviews = reviewModule.reopenDueHeldReviews;
  reviewModule.reopenDueHeldReviews();
  const importModule = createImports(moduleContext);
  const policyModule = createPolicies(moduleContext);
  const annualPolicySync = policyModule.ensureAnnualPoliciesForRecognizedItems();
  if (Number(annualPolicySync?.reclassified || 0) > 0) importModule.recalculateReviews();
  const inventoryModule = createInventory(moduleContext);
  const reportModule = createReports(moduleContext);
  const auditModule = createAudit(moduleContext);
  const analyticsModule = createAnalytics(moduleContext);

  return {
    dbPath,
    save,
    audit,
    ...employeeModule,
    ...reviewModule,
    ...importModule,
    ...policyModule,
    ...inventoryModule,
    ...reportModule,
    ...auditModule,
    ...analyticsModule,
  };
}

module.exports = { createDatabase };
