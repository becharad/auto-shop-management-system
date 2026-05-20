<?php
// tools/db_deploy.php
// Idempotent database deployer for ReliaPro.
// CLI: php tools/db_deploy.php --apply [--create-db]
// WEB: set DEPLOY_TOKEN in your environment, then use /tools/db_deploy.php?apply=1&create_db=1&token=YOUR_TOKEN
declare(strict_types=1);

// ======= CONFIG =======
define('DEPLOY_TOKEN', getenv('DEPLOY_TOKEN') ?: '');
; // required for web runs

$IS_CLI = (php_sapi_name() === 'cli');
parse_str(implode('&', array_slice($argv ?? [], 1)), $cliGet);
$GET = $IS_CLI ? $cliGet : $_GET;

$APPLY     = isset($GET['apply']) && (string)$GET['apply'] !== '0';
$CREATE_DB = isset($GET['create_db']) || isset($GET['create-db']);
$DRY_RUN   = isset($GET['dry_run']) || isset($GET['dry-run']);

if (!$IS_CLI) {
  header('Content-Type: application/json; charset=utf-8');
  if (DEPLOY_TOKEN === '') {
    http_response_code(403);
    echo json_encode(['error' => 'Set DEPLOY_TOKEN environment variable']); exit;
  }
  if (($GET['token'] ?? '') !== DEPLOY_TOKEN) {
    http_response_code(403);
    echo json_encode(['error' => 'Bad or missing token']); exit;
  }
}

function out($obj) {
  global $IS_CLI;
  $json = json_encode($obj, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  if ($IS_CLI) echo $json . PHP_EOL; else echo $json;
}

$cfg = require __DIR__ . '/../api/config.db.php';

// Minimal server-level PDO (no dbname) so we can optionally CREATE DATABASE
function pdo_server(array $cfg): PDO {
  $dsn = "mysql:host={$cfg['host']};charset={$cfg['charset']}";
  return new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
}

// Normal DB PDO (with dbname)
function pdo_db(array $cfg): PDO {
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";
  return new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
}

// Try to create the database (if privileges allow)
$createdDb = false;
if ($CREATE_DB) {
  try {
    $pdo = pdo_server($cfg);
    $sql = sprintf(
      "CREATE DATABASE IF NOT EXISTS `%s` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      str_replace('`','``', $cfg['dbname'])
    );
    if ($DRY_RUN) {
      out(['note' => 'DRY RUN', 'would_run' => $sql]);
    } else {
      $pdo->exec($sql);
      $createdDb = true;
    }
  } catch (Throwable $e) {
    // Most shared hosts won’t allow this; continue gracefully.
    out(['warn' => 'CREATE DATABASE not permitted (likely fine on shared hosting)', 'detail' => $e->getMessage()]);
  }
}

$pdo = pdo_db($cfg);

// Ensure migrations table
if (!$DRY_RUN) {
  $pdo->exec("CREATE TABLE IF NOT EXISTS schema_migrations (
    version    VARCHAR(64) PRIMARY KEY,
    applied_at DATETIME NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

// Helper to check if migration applied
$applied = [];
if (!$DRY_RUN) {
  $rows = $pdo->query("SELECT version FROM schema_migrations")->fetchAll();
  foreach ($rows as $r) $applied[$r['version']] = true;
}

function now_utc(): string {
  $dt = new DateTime('now', new DateTimeZone('UTC'));
  return $dt->format('Y-m-d H:i:s');
}

// Read customers sequence seed if present
$customersSeq = 1;
$seqFile = __DIR__ . '/../data/customers-seq.txt';
if (file_exists($seqFile)) {
  $val = (int)trim(file_get_contents($seqFile));
  if ($val > $customersSeq) $customersSeq = $val;
}

// ----------------- Define migrations -----------------
$migrations = [
  '0001_customers' => function(PDO $pdo) use ($customersSeq, $DRY_RUN) {
    $stmts = [
      // Customers table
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
      // Link table
      "CREATE TABLE IF NOT EXISTS customer_assets_link (
        customer_id  VARCHAR(16) NOT NULL,
        asset_id     VARCHAR(32) NOT NULL,
        PRIMARY KEY (customer_id, asset_id),
        KEY idx_cal_asset (asset_id),
        CONSTRAINT fk_cal_customer
          FOREIGN KEY (customer_id) REFERENCES customers(id)
          ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
      // Sequences table
      "CREATE TABLE IF NOT EXISTS sequences (
        name   VARCHAR(64) PRIMARY KEY,
        value  INT NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
      // Seed/align customers sequence
      sprintf(
        "INSERT INTO sequences (name, value)
         VALUES ('customers', %d)
         ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value))",
        max(1, (int)$customersSeq)
      ),
    ];
    if ($DRY_RUN) return $stmts;

    $pdo->beginTransaction();
    try {
      foreach ($stmts as $sql) { $pdo->exec($sql); }
      $pdo->commit();
    } catch (Throwable $e) {
      $pdo->rollBack();
      throw $e;
    }
    return ['ok' => true];
  },
];
// ----------------- end migrations -----------------

if (!$APPLY) {
  out([
    'note' => 'Pass --apply (CLI) or ?apply=1 (web) to execute. Use --create-db to attempt DB creation.',
    'database' => $cfg['dbname'],
    'can_create_db' => $CREATE_DB,
    'dry_run' => $DRY_RUN,
    'pending' => array_values(array_diff(array_keys($migrations), array_keys($applied))),
  ]);
  exit;
}

$results = [
  'created_database' => $createdDb,
  'applied' => [],
  'skipped' => [],
];

foreach ($migrations as $ver => $fn) {
  if (isset($applied[$ver])) {
    $results['skipped'][] = $ver;
    continue;
  }
  try {
    $res = $fn($pdo);
    if ($DRY_RUN) {
      $results['applied'][] = ['version' => $ver, 'dry_run_sql' => $res];
      continue;
    }
    $st = $pdo->prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (:v, :t)");
    $st->execute([':v' => $ver, ':t' => now_utc()]);
    $results['applied'][] = ['version' => $ver, 'result' => $res];
  } catch (Throwable $e) {
    http_response_code(500);
    out(['error' => 'Migration failed', 'version' => $ver, 'detail' => $e->getMessage()]);
    exit;
  }
}

out($results);
