<?php
// tools/migrate_customers_json_to_mysql.php
// One-time importer: /data/customers.json  -> MySQL (customers, customer_assets_link, sequences)
// Run via browser:  ?confirm=1   (optionally add &dry_run=1 to preview)
// Run via CLI:      php tools/migrate_customers_json_to_mysql.php --confirm [--dry_run]
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

require __DIR__ . '/../api/db.php';

$IS_CLI   = (php_sapi_name() === 'cli');
$CONFIRM  = $IS_CLI
  ? in_array('--confirm', $argv ?? [], true)
  : (isset($_GET['confirm']) && $_GET['confirm'] === '1');
$DRY_RUN  = $IS_CLI
  ? in_array('--dry_run', $argv ?? [], true)
  : (isset($_GET['dry_run']) || isset($_GET['dry-run']));

function out($obj, int $code = 200) {
  http_response_code($code);
  echo json_encode($obj, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  exit;
}

if (!$CONFIRM) {
  out(['note' => 'No-op. Append ?confirm=1 to run (or --confirm in CLI). You can also add &dry_run=1.']);
}

$pdo = db();

// Locate customers.json (try a few common locations)
$paths = [
  __DIR__ . '/../data/customers.json',
  __DIR__ . '/../../data/customers.json',
  __DIR__ . '/../public/data/customers.json',
];
$jsonPath = null;
foreach ($paths as $p) {
  if (file_exists($p)) { $jsonPath = $p; break; }
}
if (!$jsonPath) {
  out(['error' => 'customers.json not found', 'looked_in' => $paths], 500);
}

$raw = file_get_contents($jsonPath);
if ($raw === false) out(['error' => 'Failed to read customers.json', 'path' => $jsonPath], 500);

$list = json_decode($raw, true);
if (!is_array($list)) out(['error' => 'Invalid JSON (expected array at top level).', 'path' => $jsonPath], 500);

// Prepare statements (UPSERT + links)
$insertSql = "
  INSERT INTO customers
    (id, first_name, last_name, name, email, phone, mobile, street, city, state, zip, started, created_at, updated_at)
  VALUES
    (:id, :first_name, :last_name, :name, :email, :phone, :mobile, :street, :city, :state, :zip, :started, :created_at, :updated_at)
  ON DUPLICATE KEY UPDATE
    first_name=VALUES(first_name), last_name=VALUES(last_name), name=VALUES(name),
    email=VALUES(email), phone=VALUES(phone), mobile=VALUES(mobile),
    street=VALUES(street), city=VALUES(city), state=VALUES(state), zip=VALUES(zip),
    started=VALUES(started), updated_at=VALUES(updated_at)
";

$linkDelSql = "DELETE FROM customer_assets_link WHERE customer_id=:id";
$linkInsSql = "INSERT IGNORE INTO customer_assets_link (customer_id, asset_id) VALUES (:cid, :aid)";

$ins    = $pdo->prepare($insertSql);
$delLnk = $pdo->prepare($linkDelSql);
$insLnk = $pdo->prepare($linkInsSql);

$startTs = microtime(true);
$imported = 0;
$failed   = 0;

// Ensure required tables exist (in case deploy step wasn’t run)
$ensureDDL = [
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
];

try {
  foreach ($ensureDDL as $sql) { $pdo->exec($sql); }
} catch (Throwable $e) {
  out(['error' => 'Failed to ensure tables exist', 'detail' => $e->getMessage()], 500);
}

// Optional dry-run summary
if ($DRY_RUN) {
  out([
    'dry_run'  => true,
    'path'     => $jsonPath,
    'count'    => count($list),
    'example'  => $list ? array_intersect_key($list[0], array_flip(['id','firstName','lastName','name','email','phone','mobile','address','linkedAssetIds','created','updated','started'])) : null,
  ]);
}

// Import
$pdo->beginTransaction();
try {
  foreach ($list as $c) {
    // Normalize fields
    $id   = (string)($c['id'] ?? '');
    if ($id === '') { $failed++; continue; }

    $first = trim((string)($c['firstName'] ?? ''));
    $last  = trim((string)($c['lastName']  ?? ''));
    $name  = trim((string)($c['name']      ?? ($first . ' ' . $last)));
    $email = trim((string)($c['email']     ?? ''));
    $phone = trim((string)($c['phone']     ?? ''));
    $mobile= trim((string)($c['mobile']    ?? ''));
    $addr  = (array)($c['address'] ?? []);
    $street= trim((string)($addr['street'] ?? ''));
    $city  = trim((string)($addr['city']   ?? ''));
    $state = trim((string)($addr['state']  ?? ''));
    $zip   = trim((string)($addr['zip']    ?? ''));
    $started = isset($c['started']) && $c['started'] !== '' ? substr((string)$c['started'], 0, 10) : null;

    $created = gmdate('Y-m-d H:i:s', strtotime($c['created'] ?? 'now'));
    $updated = gmdate('Y-m-d H:i:s', strtotime($c['updated'] ?? 'now'));

    $ins->execute([
      ':id'         => $id,
      ':first_name' => $first,
      ':last_name'  => $last,
      ':name'       => $name,
      ':email'      => $email,
      ':phone'      => $phone,
      ':mobile'     => $mobile,
      ':street'     => $street,
      ':city'       => $city,
      ':state'      => $state,
      ':zip'        => $zip,
      ':started'    => $started,
      ':created_at' => $created,
      ':updated_at' => $updated,
    ]);
    $imported++;

    // Links
    $delLnk->execute([':id' => $id]);
    foreach ((array)($c['linkedAssetIds'] ?? []) as $aid) {
      $aid = (string)$aid;
      if ($aid !== '') {
        $insLnk->execute([':cid' => $id, ':aid' => $aid]);
      }
    }
  }

  // Align sequence: set to max of (current value, customers-seq.txt, max ID+1)
  $maxRow = $pdo->query("SELECT MAX(CAST(SUBSTRING_INDEX(id, '-', -1) AS UNSIGNED)) AS n FROM customers")->fetch();
  $maxNum = (int)($maxRow['n'] ?? 0);
  $next   = max(1, $maxNum + 1);

  // Use customers-seq.txt if present and higher
  $seqFile = __DIR__ . '/../data/customers-seq.txt';
  if (file_exists($seqFile)) {
    $fileVal = (int)trim(file_get_contents($seqFile));
    $next = max($next, $fileVal);
  }

  $pdo->prepare("
    INSERT INTO sequences (name, value) VALUES ('customers', :v)
    ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value), :v)
  ")->execute([':v' => $next]);

  $pdo->commit();
} catch (Throwable $e) {
  if ($pdo->inTransaction()) $pdo->rollBack();
  out(['error' => 'Migration failed', 'detail' => $e->getMessage()], 500);
}

$elapsedMs = (int)round((microtime(true) - $startTs) * 1000);
out(['ok' => true, 'path' => $jsonPath, 'imported' => $imported, 'failed' => $failed, 'elapsed_ms' => $elapsedMs]);
