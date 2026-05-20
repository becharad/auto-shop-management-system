<?php
// /reliapro/tools/migrate_workorders_json_to_mysql.php
// Imports legacy /data/workorders.json into MySQL workorders table (headline cols + payload JSON)
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');

require __DIR__ . '/../api/db.php';

function to_mysql_dt(?string $iso): ?string {
  if ($iso === null) return null;
  $s = trim((string)$iso);
  if ($s === '') return null;
  $ts = strtotime($s);
  if ($ts === false) return null;
  return gmdate('Y-m-d H:i:s', $ts);
}

function num($v, $d=0.0): float {
  if ($v === null || $v === '') return (float)$d;
  return is_numeric($v) ? (float)$v : (float)$d;
}

function normalize_tax_fraction($v): float {
  if ($v === null || $v === '') return 0.0;
  $t = floatval($v);
  if ($t < 0) $t = 0.0;
  // if someone stored 7 instead of 0.07, normalize for column only
  if ($t > 1.0) $t = $t / 100.0;
  return $t;
}

$pdo = db();

// locate JSON store
$paths = [
  __DIR__ . '/../data/workorders.json',
  __DIR__ . '/../public/data/workorders.json',
  __DIR__ . '/../../data/workorders.json',
];
$jsonPath = null;
foreach ($paths as $p) { if (is_file($p)) { $jsonPath = $p; break; } }

if (!$jsonPath) {
  http_response_code(404);
  echo json_encode(['error'=>'workorders.json not found', 'tried'=>$paths], JSON_UNESCAPED_SLASHES);
  exit;
}

$raw = file_get_contents($jsonPath) ?: '[]';
$list = json_decode($raw, true);
if (!is_array($list)) $list = [];

$confirm = isset($_GET['confirm']) && $_GET['confirm'] == '1';
$dryRun  = isset($_GET['dry_run']) || isset($_GET['dry-run']);

if (!$confirm) {
  echo json_encode([
    'ok' => true,
    'dry_run' => true,
    'count' => count($list),
    'hint' => 'Re-run with ?confirm=1 to import. Add &dry_run=1 to preview first 3 rows.'
  ], JSON_UNESCAPED_SLASHES);
  exit;
}

$pdo->beginTransaction();
try {

  $sql = "INSERT INTO workorders
    (id, status, asset_id, customer_id, summary, assigned_to,
     arrival_at, due_date, departure_date,
     mileage_in, mileage_out, default_labor_rate,
     tax_rate, discount, deposit,
     payload, created_at, updated_at)
   VALUES
    (:id, :status, :asset_id, :customer_id, :summary, :assigned_to,
     :arrival_at, :due_date, :departure_date,
     :mileage_in, :mileage_out, :default_labor_rate,
     :tax_rate, :discount, :deposit,
     :payload, :created_at, :updated_at)
   ON DUPLICATE KEY UPDATE
     status=VALUES(status),
     asset_id=VALUES(asset_id),
     customer_id=VALUES(customer_id),
     summary=VALUES(summary),
     assigned_to=VALUES(assigned_to),
     arrival_at=VALUES(arrival_at),
     due_date=VALUES(due_date),
     departure_date=VALUES(departure_date),
     mileage_in=VALUES(mileage_in),
     mileage_out=VALUES(mileage_out),
     default_labor_rate=VALUES(default_labor_rate),
     tax_rate=VALUES(tax_rate),
     discount=VALUES(discount),
     deposit=VALUES(deposit),
     payload=VALUES(payload),
     updated_at=VALUES(updated_at)";

  $st = $pdo->prepare($sql);

  $imported = 0;
  $previewRows = [];
  $maxSuffix = 0;

  foreach ($list as $wo) {
    if (!is_array($wo)) continue;

    $id = trim((string)($wo['id'] ?? ''));
    if ($id === '') continue;

    if (preg_match('/^WO-(\d+)$/', $id, $m)) {
      $n = (int)$m[1];
      if ($n > $maxSuffix) $maxSuffix = $n;
    }

    // headline fields (columns)
    $billing = is_array($wo['billing'] ?? null) ? $wo['billing'] : [];

    $taxCandidate = $wo['taxRate'] ?? ($billing['taxRate'] ?? 0);
    $discount     = $wo['discount'] ?? ($billing['discount'] ?? 0);
    $deposit      = $wo['deposit'] ?? ($billing['deposit'] ?? 0);

    // full object preserved as payload (no loss)
    $payload = json_encode($wo, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($payload === false) $payload = '{}';

    $createdAt = to_mysql_dt($wo['createdAt'] ?? null) ?? now_utc();
    $updatedAt = to_mysql_dt($wo['updatedAt'] ?? null) ?? $createdAt;

    $params = [
      ':id' => $id,
      ':status' => (string)($wo['status'] ?? 'request'),
      ':asset_id' => ($wo['assetId'] ?? '') !== '' ? (string)$wo['assetId'] : null,
      ':customer_id' => ($wo['customerId'] ?? '') !== '' ? (string)$wo['customerId'] : null,
      ':summary' => (string)($wo['summary'] ?? ''),
      ':assigned_to' => (string)($wo['assignedTo'] ?? ''),

      // your schema uses DATETIME for all three
      ':arrival_at' => to_mysql_dt($wo['arrivalAt'] ?? null),
      ':due_date' => to_mysql_dt($wo['dueDate'] ?? null),
      ':departure_date' => to_mysql_dt($wo['departureDate'] ?? null),

      ':mileage_in' => isset($wo['mileageIn']) ? (int)$wo['mileageIn'] : null,
      ':mileage_out' => isset($wo['mileageOut']) ? (int)$wo['mileageOut'] : null,

      ':default_labor_rate' => isset($wo['defaultLaborRate'])
                                ? num($wo['defaultLaborRate'], 0)
                                : null,

      // column stores normalized fraction; payload stores original float
      ':tax_rate' => normalize_tax_fraction($taxCandidate),
      ':discount' => num($discount, 0),
      ':deposit' => num($deposit, 0),

      ':payload' => $payload,
      ':created_at' => $createdAt,
      ':updated_at' => $updatedAt,
    ];

    if ($dryRun) {
      if (count($previewRows) < 3) $previewRows[] = $params;
      continue;
    }

    $st->execute($params);
    $imported++;
  }

  if ($dryRun) {
    $pdo->rollBack();
    echo json_encode([
      'ok'=>true,
      'dry_run'=>true,
      'count'=>count($list),
      'preview_first3'=>$previewRows
    ], JSON_UNESCAPED_SLASHES);
    exit;
  }

  // bump sequence to max numeric suffix found
  $pdo->prepare("
    INSERT INTO sequences (name, value)
    VALUES ('workorders', :v)
    ON DUPLICATE KEY UPDATE value = GREATEST(value, :v)
  ")->execute([':v'=>$maxSuffix]);

  $pdo->commit();

  echo json_encode([
    'ok'=>true,
    'imported'=>$imported,
    'max_seq'=>$maxSuffix,
    'source'=>$jsonPath
  ], JSON_UNESCAPED_SLASHES);

} catch (Throwable $e) {
  if ($pdo->inTransaction()) {
    try { $pdo->rollBack(); } catch (Throwable $__) {}
  }
  http_response_code(500);
  echo json_encode(['error'=>'import failed','detail'=>$e->getMessage()], JSON_UNESCAPED_SLASHES);
}
