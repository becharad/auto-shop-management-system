<?php
// tools/db_deploy_min.php
// Idempotent schema deployer that ONLY connects to your existing DB.
// WEB: set DEPLOY_TOKEN in your environment, then use /tools/db_deploy_min.php?apply=1&token=YOUR_TOKEN
// CLI: php tools/db_deploy_min.php --apply
declare(strict_types=1);

// ======= CONFIG =======
define('DEPLOY_TOKEN', getenv('DEPLOY_TOKEN') ?: ''); // required for web runs

$IS_CLI = (php_sapi_name() === 'cli');

// Parse args/query
if ($IS_CLI) {
  parse_str(implode('&', array_slice($argv ?? [], 1)), $GET);
} else {
  header('Content-Type: application/json; charset=utf-8');
  $GET = $_GET;
  if (DEPLOY_TOKEN === '') {
    http_response_code(403);
    echo json_encode(['error' => 'Set DEPLOY_TOKEN environment variable']); exit;
  }
  if (($GET['token'] ?? '') !== DEPLOY_TOKEN) {
    http_response_code(403);
    echo json_encode(['error' => 'Bad or missing token']); exit;
  }
}

$APPLY   = isset($GET['apply']) && (string)$GET['apply'] !== '0';
$DRY_RUN = isset($GET['dry_run']) || isset($GET['dry-run']);

// ========== helpers ==========
function out($obj) {
  echo json_encode($obj, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
}
function now_utc(): string {
  $dt = new DateTime('now', new DateTimeZone('UTC'));
  return $dt->format('Y-m-d H:i:s');
}

// ========== connect to DB directly ==========
try {
  $cfg = require __DIR__ . '/../api/config.db.php';
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";
  $pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
} catch (Throwable $e) {
  http_response_code(500);
  out(['error' => 'DB connect failed', 'detail' => $e->getMessage()]);
  exit;
}

// Ensure migrations table
try {
  if (!$DRY_RUN) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS schema_migrations (
      version    VARCHAR(64) PRIMARY KEY,
      applied_at DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
  }
} catch (Throwable $e) {
  http_response_code(500);
  out(['error' => 'Failed to ensure schema_migrations', 'detail' => $e->getMessage()]);
  exit;
}

// Build applied set
$applied = [];
if (!$DRY_RUN) {
  foreach ($pdo->query("SELECT version FROM schema_migrations")->fetchAll() as $r) {
    $applied[$r['version']] = true;
  }
}

// sequences seed from JSON file if present
$customersSeq = 1;
$seqFile = __DIR__ . '/../data/customers-seq.txt';
if (file_exists($seqFile)) {
  $val = (int)trim(file_get_contents($seqFile));
  if ($val > $customersSeq) $customersSeq = $val;
}

$assetsSeq = 1;
$aseqFile = __DIR__ . '/../data/assets-seq.txt';
if (file_exists($aseqFile)) {
  $val = (int)trim(file_get_contents($aseqFile));
  if ($val > $assetsSeq) $assetsSeq = $val;
}
// ---- NEW: workorders seq (for WO-0001 style ids) ----
$workordersSeq = 1;
$wseqFile = __DIR__ . '/../data/workorders-seq.txt';
if (file_exists($wseqFile)) {
  $val = (int)trim((string)file_get_contents($wseqFile));
  if ($val > $workordersSeq) $workordersSeq = $val;
}


// ========== define migrations ==========
// ========== define migrations ==========
$migrations = [
  '0001_customers' => function(PDO $pdo) use ($customersSeq, $DRY_RUN) {
    $stmts = [
      "CREATE TABLE IF NOT EXISTS customers (
        id           VARCHAR(16)  NOT NULL,
        first_name   VARCHAR(100) NOT NULL DEFAULT '',
        last_name    VARCHAR(100) NOT NULL DEFAULT '',
        name         VARCHAR(200) NOT NULL DEFAULT '',
        email        VARCHAR(255) NOT NULL DEFAULT '',
        phone        VARCHAR(32)  NOT NULL DEFAULT '',
        mobile       VARCHAR(32)  NOT NULL DEFAULT '',
        street       VARCHAR(200) NOT NULL DEFAULT '',
        city         VARCHAR(100) NOT NULL DEFAULT '',
        state        VARCHAR(32)  NOT NULL DEFAULT '',
        zip          VARCHAR(20)  NOT NULL DEFAULT '',
        started      DATE         NULL,
        created_at   DATETIME     NOT NULL,
        updated_at   DATETIME     NOT NULL,
        PRIMARY KEY (id),
        KEY idx_customers_email(email),
        KEY idx_customers_phone(phone),
        KEY idx_customers_name(name),
        KEY idx_customers_city(city),
        KEY idx_customers_state(state),
        KEY idx_customers_zip(zip)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

      "CREATE TABLE IF NOT EXISTS customer_assets_link (
        customer_id  VARCHAR(16) NOT NULL,
        asset_id     VARCHAR(32) NOT NULL,
        PRIMARY KEY (customer_id, asset_id),
        KEY idx_cal_asset (asset_id),
        CONSTRAINT fk_cal_customer
          FOREIGN KEY (customer_id) REFERENCES customers(id)
          ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

      "CREATE TABLE IF NOT EXISTS sequences (
        name   VARCHAR(64) PRIMARY KEY,
        value  INT NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

      sprintf(
        "INSERT INTO sequences (name, value)
         VALUES ('customers', %d)
         ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value))",
        max(1, (int)$customersSeq)
      ),
    ];

    if ($DRY_RUN) return $stmts;

    // IMPORTANT: No transaction here; DDL autocommits on MySQL.
    foreach ($stmts as $sql) {
      try {
        $pdo->exec($sql);
      } catch (Throwable $e) {
        // Surface the exact SQL that failed for fast debugging.
        throw new RuntimeException("Failed SQL: " . $sql . " | " . $e->getMessage());
      }
    }
    return ['ok' => true];
  },
  '0002_assets' => function(PDO $pdo) use ($assetsSeq, $DRY_RUN) {
  $stmts = [
    "CREATE TABLE IF NOT EXISTS assets (
      id            VARCHAR(16)  NOT NULL,
      name          VARCHAR(200) NOT NULL DEFAULT '',
      plate         VARCHAR(32)  NOT NULL DEFAULT '',
      vin           VARCHAR(32)  NOT NULL DEFAULT '',
      odometer      INT UNSIGNED NOT NULL DEFAULT 0,
      year          SMALLINT UNSIGNED NULL,
      make          VARCHAR(100) NOT NULL DEFAULT '',
      model         VARCHAR(100) NOT NULL DEFAULT '',
      trim          VARCHAR(100) NOT NULL DEFAULT '',
      body          VARCHAR(100) NOT NULL DEFAULT '',
      engine        VARCHAR(100) NOT NULL DEFAULT '',
      drivetrain    VARCHAR(50)  NOT NULL DEFAULT '',
      transmission  VARCHAR(50)  NOT NULL DEFAULT '',
      color         VARCHAR(50)  NOT NULL DEFAULT '',
      notes         TEXT NULL,
      created_at    DATETIME     NOT NULL,
      updated_at    DATETIME     NOT NULL,
      PRIMARY KEY (id),
      KEY idx_assets_plate (plate),
      KEY idx_assets_vin (vin),
      KEY idx_assets_name (name),
      KEY idx_assets_make (make),
      KEY idx_assets_model (model),
      KEY idx_assets_year (year)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

    /* ensure sequences row for assets */
    sprintf(
      "INSERT INTO sequences (name, value)
       VALUES ('assets', %d)
       ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value))",
      max(1, (int)$assetsSeq)
    ),
  ];

  if ($DRY_RUN) return $stmts;
  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage()); }
  }
  return ['ok' => true];
},
'0003_assets_extras' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // Add columns for plateState, fuel, unitNo, imageUrl
    "ALTER TABLE assets
      ADD COLUMN plate_state VARCHAR(10) NOT NULL DEFAULT '' AFTER plate,
      ADD COLUMN fuel        VARCHAR(20) NOT NULL DEFAULT '' AFTER color,
      ADD COLUMN unit_no     VARCHAR(50) NOT NULL DEFAULT '' AFTER odometer,
      ADD COLUMN image_url   VARCHAR(500) NULL DEFAULT NULL AFTER color",
    // Docs table: multiple paths per asset (keeps files in /data, stores only paths/labels)
    "CREATE TABLE IF NOT EXISTS asset_docs (
      id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      asset_id    VARCHAR(16) NOT NULL,
      path        VARCHAR(500) NOT NULL,
      label       VARCHAR(200) NOT NULL DEFAULT '',
      mime        VARCHAR(100) NOT NULL DEFAULT '',
      size_bytes  INT UNSIGNED NULL,
      sort_order  INT NOT NULL DEFAULT 0,
      created_at  DATETIME NOT NULL,
      updated_at  DATETIME NOT NULL,
      KEY idx_asset_docs_asset (asset_id),
      KEY idx_asset_docs_sort (sort_order),
      CONSTRAINT fk_asset_docs_asset
        FOREIGN KEY (asset_id) REFERENCES assets(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
  ];

  if ($DRY_RUN) return $stmts;
  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) {
      // If columns already exist (because you re-ran), skip ALTER error and keep going
      if (stripos($e->getMessage(), 'Duplicate column') !== false) continue;
      throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage());
    }
  }
  return ['ok'=>true];
},

'0004_cal_pk_auto_id' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // Ensure standalone indexes exist BEFORE dropping composite PK (FK needs customer_id indexed)
    "CREATE INDEX idx_cal_customer ON customer_assets_link (customer_id)",
    "CREATE INDEX idx_cal_asset    ON customer_assets_link (asset_id)",

    // 1) Add surrogate column as NULL-able first (cannot be AI yet and mustn't collide with existing PK)
    "ALTER TABLE customer_assets_link
       ADD COLUMN id INT UNSIGNED NULL FIRST",

    // 2) Populate unique ids for existing rows
    "SET @i := 0",
    "UPDATE customer_assets_link
       SET id = (@i := @i + 1)
     WHERE id IS NULL
     ORDER BY customer_id, asset_id",

    // 3) Make it NOT NULL now that every row has a value
    "ALTER TABLE customer_assets_link
       MODIFY id INT UNSIGNED NOT NULL",

    // 4) Drop the old composite PK (FK remains valid because customer_id has an index)
    "ALTER TABLE customer_assets_link
       DROP PRIMARY KEY",

    // 5) Promote the new surrogate column to PRIMARY KEY
    "ALTER TABLE customer_assets_link
       ADD PRIMARY KEY (id)",

    // 6) Only now can we flip it to AUTO_INCREMENT (it is a key at this point)
    "ALTER TABLE customer_assets_link
       MODIFY id INT UNSIGNED NOT NULL AUTO_INCREMENT",

    // 7) Preserve pair-level uniqueness
    "CREATE UNIQUE INDEX uniq_cal_pair ON customer_assets_link (asset_id, customer_id)"
  ];

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) {
    try {
      $pdo->exec($sql);
    } catch (Throwable $e) {
      $msg = $e->getMessage();

      // Re-run safety: ignore harmless duplicates / already-done errors
      if (
        stripos($msg, 'Duplicate key name') !== false ||
        stripos($msg, 'already exists') !== false ||
        stripos($msg, 'Multiple primary key') !== false ||
        stripos($msg, 'Duplicate column name') !== false ||
        stripos($msg, 'Cannot drop index \'PRIMARY\'') !== false // if PK already swapped
      ) {
        continue;
      }

      throw new RuntimeException('Failed SQL: '.$sql.' | '.$msg);
    }
  }
  return ['ok'=>true];
},

'0005_assets_id_widen' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // Drop FK first (name matches your deployer)
    "ALTER TABLE asset_docs DROP FOREIGN KEY fk_asset_docs_asset",

    // Widen both sides of the relationship
    "ALTER TABLE assets MODIFY id VARCHAR(32) NOT NULL",
    "ALTER TABLE asset_docs MODIFY asset_id VARCHAR(32) NOT NULL",

    // Recreate FK with new width
    "ALTER TABLE asset_docs
       ADD CONSTRAINT fk_asset_docs_asset
       FOREIGN KEY (asset_id) REFERENCES assets(id)
       ON DELETE CASCADE"
  ];

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) {
      $msg = $e->getMessage();
      // tolerate re-runs / already-widened cases
      if (stripos($msg, 'cannot drop foreign key') !== false ||
          stripos($msg, 'Duplicate') !== false ||
          stripos($msg, 'already exists') !== false ||
          stripos($msg, 'key column') !== false) {
        continue;
      }
      throw new RuntimeException('Failed SQL: '.$sql.' | '.$msg);
    }
  }
  return ['ok'=>true];
},
'0006_shop' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // 1) Core shop (single-row table, id=1)
    "CREATE TABLE IF NOT EXISTS shop (
      id              TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      name            VARCHAR(100) NOT NULL DEFAULT '',
      legal_name      VARCHAR(150) DEFAULT NULL,
      phone           VARCHAR(40)  DEFAULT NULL,
      email           VARCHAR(150) DEFAULT NULL,
      website         VARCHAR(200) DEFAULT NULL,
      tax_id          VARCHAR(40)  DEFAULT NULL,
      addr1           VARCHAR(120) DEFAULT NULL,
      addr2           VARCHAR(120) DEFAULT NULL,
      city            VARCHAR(80)  DEFAULT NULL,
      state           VARCHAR(30)  DEFAULT NULL,
      zip             VARCHAR(20)  DEFAULT NULL,
      country         VARCHAR(60)  DEFAULT NULL,
      tz              VARCHAR(64)  NOT NULL DEFAULT 'America/New_York',
      tax_rate        DECIMAL(6,3)  NOT NULL DEFAULT 0.000,
      labor_rate      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
      invoice_footer  MEDIUMTEXT NULL,
      pay_card        TINYINT(1) NOT NULL DEFAULT 0,
      pay_cash        TINYINT(1) NOT NULL DEFAULT 0,
      pay_ach         TINYINT(1) NOT NULL DEFAULT 0,
      pay_fin         TINYINT(1) NOT NULL DEFAULT 0,
      logo_path       VARCHAR(512) DEFAULT NULL,
      created_at      DATETIME NOT NULL,
      updated_at      DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

    // 2) Hours table WITH FK shop_id -> shop(id) and unique (shop_id,dow)
    "CREATE TABLE IF NOT EXISTS shop_hours (
      id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      shop_id     TINYINT UNSIGNED NOT NULL,
      dow         ENUM('Mon','Tue','Wed','Thu','Fri','Sat','Sun') NOT NULL,
      open_time   TIME NULL,
      close_time  TIME NULL,
      sort_order  TINYINT UNSIGNED NOT NULL,
      created_at  DATETIME NOT NULL,
      updated_at  DATETIME NOT NULL,
      UNIQUE KEY uniq_shop_dow (shop_id, dow),
      KEY idx_shop_hours_shop (shop_id),
      CONSTRAINT fk_shop_hours_shop
        FOREIGN KEY (shop_id) REFERENCES shop(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
  ];

  if ($DRY_RUN) return $stmts;

  // Execute the two CREATEs idempotently
  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage()); }
  }

  // If shop_hours existed previously WITHOUT shop_id, retrofit it (idempotent, tolerate re-runs)
  try { $pdo->exec("ALTER TABLE shop_hours ADD COLUMN shop_id TINYINT UNSIGNED NULL AFTER id"); }
  catch (Throwable $e) { /* ignore if exists */ }

  // Backfill missing shop_id to 1
  try { $pdo->exec("UPDATE shop_hours SET shop_id=1 WHERE shop_id IS NULL"); } catch (Throwable $e) {}

  // Ensure NOT NULL
  try { $pdo->exec("ALTER TABLE shop_hours MODIFY shop_id TINYINT UNSIGNED NOT NULL"); } catch (Throwable $e) {}

  // Ensure FK exists (ignore if already present)
  try {
    $pdo->exec("ALTER TABLE shop_hours
      ADD CONSTRAINT fk_shop_hours_shop
      FOREIGN KEY (shop_id) REFERENCES shop(id)
      ON DELETE CASCADE");
  } catch (Throwable $e) { /* ignore if already exists */ }

  // Ensure composite unique and index; drop old uniq if present
  try { $pdo->exec("CREATE UNIQUE INDEX uniq_shop_dow ON shop_hours (shop_id, dow)"); } catch (Throwable $e) {}
  try { $pdo->exec("CREATE INDEX idx_shop_hours_shop ON shop_hours (shop_id)"); } catch (Throwable $e) {}
  try { $pdo->exec("DROP INDEX uniq_dow ON shop_hours"); } catch (Throwable $e) {}

  // Seed: guarantee shop id=1
  $now = (new DateTime('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s');
  $seedShop = $pdo->prepare("
    INSERT INTO shop
      (id, name, legal_name, phone, email, website, tax_id, addr1, addr2, city, state, zip, country, tz,
       tax_rate, labor_rate, invoice_footer, pay_card, pay_cash, pay_ach, pay_fin, logo_path, created_at, updated_at)
    VALUES
      (1, '', '', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'America/New_York',
       0.000, 0.00, NULL, 0, 0, 0, 0, NULL, :c, :u)
    ON DUPLICATE KEY UPDATE updated_at = VALUES(updated_at)
  ");
  $seedShop->execute([':c'=>$now, ':u'=>$now]);

  // Seed 7 rows for shop_id=1 (INSERT IGNORE keeps it idempotent)
  $insH = $pdo->prepare("
    INSERT IGNORE INTO shop_hours (shop_id, dow, open_time, close_time, sort_order, created_at, updated_at)
    VALUES (1, :d, NULL, NULL, :o, :c, :u)
  ");
  $order = ['Mon'=>1,'Tue'=>2,'Wed'=>3,'Thu'=>4,'Fri'=>5,'Sat'=>6,'Sun'=>7];
  foreach ($order as $dow=>$ord) {
    $insH->execute([':d'=>$dow, ':o'=>$ord, ':c'=>$now, ':u'=>$now]);
  }

  return ['ok'=>true];
},
// -------------------- NEW: 0007_auth --------------------
'0007_auth' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // Users: supports username login (unique), optional email, roles, active flag
    "CREATE TABLE IF NOT EXISTS users (
      id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      username      VARCHAR(190) NOT NULL UNIQUE,
      email         VARCHAR(190) NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      name          VARCHAR(120) NOT NULL,
      role          ENUM('owner','manager','frontdesk','tech','viewer') NOT NULL DEFAULT 'owner',
      is_active     TINYINT(1) NOT NULL DEFAULT 1,
      created_at    DATETIME NOT NULL,
      updated_at    DATETIME NOT NULL,
      must_change_password TINYINT(1) NOT NULL DEFAULT 0,
      temp_password_expires_at DATETIME NULL,
      password_set_at DATETIME NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

    // Sessions: cookie-bound tokens with CSRF
    "CREATE TABLE IF NOT EXISTS sessions (
      id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      user_id     INT UNSIGNED NOT NULL,
      token       CHAR(64) NOT NULL UNIQUE,
      csrf        CHAR(32) NOT NULL,
      ip          VARCHAR(45) NULL,
      user_agent  VARCHAR(255) NULL,
      created_at  DATETIME NOT NULL,
      last_seen   DATETIME NULL,
      expires_at  DATETIME NOT NULL,
      revoked_at  DATETIME NULL,
      KEY idx_sessions_user (user_id),
      CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",

    // Login attempts: light audit / rate limiting
    "CREATE TABLE IF NOT EXISTS login_attempts (
      id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      username     VARCHAR(190) NOT NULL,
      ip           VARCHAR(45) NULL,
      attempted_at DATETIME NOT NULL,
      success      TINYINT(1) NOT NULL,
      KEY idx_login_attempts_user_time (username, attempted_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  ];

  if ($DRY_RUN) {
    // Show SQL plus a note that we'd seed an owner if empty
    $stmts[] = "-- SEED: default owner (username=reliapro) only when users table is empty; password is generated unless RELIA_DEFAULT_OWNER_PASSWORD is set";
    return $stmts;
  }

  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage()); }
  }

  // Seed default owner ONLY if there are currently zero users.
  // No default password is stored in source. Set RELIA_DEFAULT_OWNER_PASSWORD,
  // or a one-time random password will be generated and returned by this run.
  $seeded = false;
  $initialPassword = null;
  try {
    $c = (int)$pdo->query("SELECT COUNT(*) AS c FROM users")->fetch()['c'];
    if ($c === 0) {
      // Prefer Argon2id when available; fallback to DEFAULT (bcrypt) otherwise
      $algo = defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_DEFAULT;
      $seedPassword = getenv('RELIA_DEFAULT_OWNER_PASSWORD') ?: bin2hex(random_bytes(12));
      $hash = password_hash($seedPassword, $algo);
      if ($hash === false) throw new RuntimeException('password_hash failed');

      $now = now_utc();
      $ins = $pdo->prepare("INSERT INTO users (username, email, password_hash, name, role, is_active, must_change_password, created_at, updated_at)
                            VALUES (:u, :e, :h, :n, 'owner', 1, 1, :c, :u2)");
      $ins->execute([
        ':u'  => 'reliapro',
        ':e'  => null,                  // email optional; you can update later in Settings
        ':h'  => $hash,
        ':n'  => 'Relia Admin',
        ':c'  => $now,
        ':u2' => $now,
      ]);
      $seeded = true;
      $initialPassword = $seedPassword;
    }
  } catch (Throwable $e) {
    throw new RuntimeException('Default user seed failed: '.$e->getMessage());
  }

  $result = ['ok'=>true, 'seeded_default_owner_when_empty'=>$seeded];
  if ($seeded) {
    $result['initial_owner_username'] = 'reliapro';
    $result['initial_owner_password'] = $initialPassword;
    $result['initial_owner_password_note'] = 'Save this once, then change it after first login.';
  }
  return $result;
},
// ------------------ END NEW: 0007_auth ------------------
'0008_shop_agreements' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [
    // Agreement text store keyed by (shop_id, type)
    "CREATE TABLE IF NOT EXISTS shop_agreements (
      id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      shop_id     TINYINT UNSIGNED NOT NULL,
      type        ENUM('repair','terms') NOT NULL,
      title       VARCHAR(150) DEFAULT NULL,
      body        MEDIUMTEXT NULL,
      created_at  DATETIME NOT NULL,
      updated_at  DATETIME NOT NULL,
      UNIQUE KEY uniq_shop_type (shop_id, type),
      KEY idx_shop_agreements_shop (shop_id),
      CONSTRAINT fk_shop_agreements_shop
        FOREIGN KEY (shop_id) REFERENCES shop(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  ];

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) { try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage()); } }

  // Seed 'terms' from existing shop.invoice_footer (compat with print)
  try {
    $row = $pdo->query("SELECT invoice_footer FROM shop WHERE id=1")->fetch();
    $terms = (string)($row['invoice_footer'] ?? '');
    $terms = trim($terms);
    if ($terms !== '') {
      $now = (new DateTime('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s');
      $ins = $pdo->prepare("
        INSERT INTO shop_agreements (shop_id, type, title, body, created_at, updated_at)
        VALUES (1, 'terms', 'Terms & Conditions for Estimates & Invoices', :b, :c, :u)
        ON DUPLICATE KEY UPDATE body = VALUES(body), updated_at = VALUES(updated_at)
      ");
      $ins->execute([':b'=>$terms, ':c'=>$now, ':u'=>$now]);
    }
  } catch (Throwable $e) {
    // Non-fatal; table may be empty and that's okay
  }

  return ['ok'=>true];
},
'0009_shop_registration_and_drop_terms' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [];

  // Ensure registration_number exists (keep tax_id)
  $cols = $pdo->query("SHOW COLUMNS FROM shop")->fetchAll(PDO::FETCH_COLUMN, 0);
  $hasReg = in_array('registration_number', $cols, true);
  $hasInv = in_array('invoice_footer', $cols, true);

  if (!$hasReg) {
    $stmts[] = "ALTER TABLE shop ADD COLUMN registration_number VARCHAR(64) NULL AFTER website";
  }

  // If we still have invoice_footer, seed agreements('terms') if needed, then drop the column
  if ($hasInv) {
    $stmts[] = "INSERT INTO shop_agreements (shop_id, type, title, body, created_at, updated_at)
                SELECT 1, 'terms', 'Terms & Conditions for Estimates & Invoices', s.invoice_footer, UTC_TIMESTAMP(), UTC_TIMESTAMP()
                FROM shop s
                WHERE s.id=1 AND COALESCE(s.invoice_footer, '') <> ''
                ON DUPLICATE KEY UPDATE body=VALUES(body), updated_at=VALUES(updated_at)";
    $stmts[] = "ALTER TABLE shop DROP COLUMN invoice_footer";
  }

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException("Failed SQL: $sql | ".$e->getMessage()); }
  }

  return ['ok'=>true, 'ops'=>count($stmts)];
},
'0010_agreements' => function(PDO $pdo) use ($DRY_RUN) {
  $stmts = [];

  // 1) Immutable "agreements" table — freezes terms and snapshots at send time
  $stmts[] = "CREATE TABLE IF NOT EXISTS agreements (
    id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    code               VARCHAR(32) NULL,
    shop_id            TINYINT UNSIGNED NOT NULL DEFAULT 1,
    type               VARCHAR(32) NOT NULL,                  -- 'repair' | 'direction_to_pay'
    status             VARCHAR(16) NOT NULL DEFAULT 'draft',  -- 'draft' | 'sent' | 'signed' | ...
    channel            VARCHAR(16) NOT NULL DEFAULT 'email',  -- email-only for now
    target             VARCHAR(255) NULL,                     -- email target
    link_token         CHAR(32) NOT NULL,                     -- unique public token
    sent_at            DATETIME NULL,
    signed_at          DATETIME NULL,

    customer_id        VARCHAR(64) NULL,
    customer_name      VARCHAR(255) NULL,
    customer_email     VARCHAR(255) NULL,
    customer_phone     VARCHAR(64) NULL,
    customer_address   TEXT NULL,

    customer_snapshot  LONGTEXT NULL,   -- JSON snapshot at send
    vehicle_snapshot   LONGTEXT NULL,   -- JSON snapshot at send
    shop_snapshot      LONGTEXT NULL,   -- JSON snapshot at send

    terms_title        VARCHAR(255) NULL,
    terms_body         MEDIUMTEXT NULL,
    terms_version      VARCHAR(64) NULL,

    insurance_company  VARCHAR(255) NULL,   -- for Direction to Pay
    claim_number       VARCHAR(64)  NULL,   -- for Direction to Pay

    signature_data     LONGTEXT NULL,   -- data URL (PNG) after signing
    sign_meta          LONGTEXT NULL,   -- JSON { ip, ua, signerName, signerEmail, signedAt }

    created_at         DATETIME NULL,
    updated_at         DATETIME NULL,

    PRIMARY KEY (id),
    UNIQUE KEY uniq_link_token (link_token),
    UNIQUE KEY uniq_code (code),
    KEY idx_type_status (type, status),
    KEY idx_sent_at (sent_at),
    KEY idx_signed_at (signed_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

  // 2) Ensure a default source row exists for 'repair' agreement language
  //    (your app reads defaults from shop_agreements(type='repair'))
  $stmts[] = "INSERT INTO shop_agreements (shop_id, type, title, body, created_at, updated_at)
              SELECT 1, 'repair', 'Repair Agreement Language', '', UTC_TIMESTAMP(), UTC_TIMESTAMP()
              FROM DUAL
              WHERE NOT EXISTS (
                SELECT 1 FROM shop_agreements WHERE shop_id=1 AND type='repair'
              )";

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) {
    try { $pdo->exec($sql); }
    catch (Throwable $e) { throw new RuntimeException('Failed SQL: '.$sql.' | '.$e->getMessage()); }
  }

  return ['ok'=>true, 'ops'=>count($stmts)];
},
// ------------------ NEW: 0011_workorders ------------------
'0011_workorders' => function(PDO $pdo) use ($workordersSeq, $DRY_RUN) {

  $create = "CREATE TABLE IF NOT EXISTS workorders (
    id                  VARCHAR(16) NOT NULL,
    status              VARCHAR(32) NOT NULL DEFAULT 'request',
    asset_id            VARCHAR(32) NULL,
    customer_id         VARCHAR(16) NULL,
    summary             VARCHAR(255) NOT NULL DEFAULT '',
    assigned_to         VARCHAR(100) NOT NULL DEFAULT '',
    arrival_at          DATETIME NULL,
    due_date            DATETIME NULL,
    departure_date      DATETIME NULL,
    mileage_in          INT NULL,
    mileage_out         INT NULL,
    default_labor_rate  DECIMAL(10,2) NULL,
    tax_rate            DECIMAL(6,3) NOT NULL DEFAULT 0.000,
    discount            DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    deposit             DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    payload             LONGTEXT NOT NULL,
    created_at          DATETIME NOT NULL,
    updated_at          DATETIME NOT NULL,
    PRIMARY KEY (id),
    KEY idx_workorders_status (status),
    KEY idx_workorders_asset (asset_id),
    KEY idx_workorders_customer (customer_id),
    KEY idx_workorders_updated (updated_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci";

  // Retrofit: if table already existed, add any missing columns (payload is the important one)
  $alter = [
    "ALTER TABLE workorders ADD COLUMN status VARCHAR(32) NOT NULL DEFAULT 'request'",
    "ALTER TABLE workorders ADD COLUMN asset_id VARCHAR(32) NULL",
    "ALTER TABLE workorders ADD COLUMN customer_id VARCHAR(16) NULL",
    "ALTER TABLE workorders ADD COLUMN summary VARCHAR(255) NOT NULL DEFAULT ''",
    "ALTER TABLE workorders ADD COLUMN assigned_to VARCHAR(100) NOT NULL DEFAULT ''",
    "ALTER TABLE workorders ADD COLUMN arrival_at DATETIME NULL",
    "ALTER TABLE workorders ADD COLUMN due_date DATETIME NULL",
    "ALTER TABLE workorders ADD COLUMN departure_date DATETIME NULL",
    "ALTER TABLE workorders ADD COLUMN mileage_in INT NULL",
    "ALTER TABLE workorders ADD COLUMN mileage_out INT NULL",
    "ALTER TABLE workorders ADD COLUMN default_labor_rate DECIMAL(10,2) NULL",
    "ALTER TABLE workorders ADD COLUMN tax_rate DECIMAL(6,3) NOT NULL DEFAULT 0.000",
    "ALTER TABLE workorders ADD COLUMN discount DECIMAL(10,2) NOT NULL DEFAULT 0.00",
    "ALTER TABLE workorders ADD COLUMN deposit DECIMAL(10,2) NOT NULL DEFAULT 0.00",
    "ALTER TABLE workorders ADD COLUMN payload LONGTEXT NOT NULL",
    "ALTER TABLE workorders ADD COLUMN created_at DATETIME NOT NULL",
    "ALTER TABLE workorders ADD COLUMN updated_at DATETIME NOT NULL"
  ];

  $seedSeq = sprintf(
    "INSERT INTO sequences (name, value)
     VALUES ('workorders', %d)
     ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value))",
    max(1, (int)$workordersSeq)
  );

  $stmts = array_merge([$create], $alter, [$seedSeq]);

  if ($DRY_RUN) return $stmts;

  foreach ($stmts as $sql) {
    try {
      $pdo->exec($sql);
    } catch (Throwable $e) {
      $msg = $e->getMessage();

      // Safe re-runs: ignore "already exists" / duplicate column / duplicate index
      if (
        stripos($msg, 'Duplicate column') !== false ||
        stripos($msg, 'already exists') !== false ||
        stripos($msg, 'Duplicate key name') !== false
      ) {
        continue;
      }

      throw new RuntimeException('Failed SQL: '.$sql.' | '.$msg);
    }
  }

  return ['ok'=>true];
},

// ------------------ END NEW: 0011_workorders ------------------

];


// ========== run or preview ==========
if (!$APPLY) {
  out([
    'note' => 'Pass ?apply=1&token=... to execute. Add &dry_run=1 to preview SQL only.',
    'database' => $cfg['dbname'],
    'pending'  => array_values(array_diff(array_keys($migrations), array_keys($applied))),
  ]);
  exit;
}

$results = ['applied' => [], 'skipped' => [], 'dry_run' => $DRY_RUN];

foreach ($migrations as $ver => $fn) {
  if (isset($applied[$ver])) {
    $results['skipped'][] = $ver;
    continue;
  }
  try {
    $res = $fn($pdo);
    if ($DRY_RUN) {
      $results['applied'][] = ['version' => $ver, 'sql' => $res];
    } else {
      $st = $pdo->prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (:v, :t)");
      $st->execute([':v' => $ver, ':t' => now_utc()]);
      $results['applied'][] = ['version' => $ver, 'result' => $res];
    }
  } catch (Throwable $e) {
    http_response_code(500);
    out(['error' => 'Migration failed', 'version' => $ver, 'detail' => $e->getMessage()]);
    exit;
  }
}






out($results);
