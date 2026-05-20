<?php
// /reliapro/api/asset.php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, X-CSRF');

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') { http_response_code(204); exit; }

require __DIR__ . '/db.php';

// _guard.php is used for auth + CSRF. Keep GET tolerant (no CSRF), but enforce for writes.
$guardLoaded = false;
$user = null; $csrf = null;
$guardPath = __DIR__ . '/_guard.php';
if (is_file($guardPath)) {
  require $guardPath;
  $guardLoaded = true;
}

$pdo = db();

function json_err(int $code, string $msg, ?string $detail = null): void {
  http_response_code($code);
  $out = ['error' => $msg];
  if (!empty($_GET['debug']) && $detail) $out['detail'] = $detail;
  echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}

function header_csrf(): string {
  // Normalized access to X-CSRF
  return $_SERVER['HTTP_X_CSRF'] ?? '';
}

function iso(?string $ts): ?string {
  if ($ts === null || $ts === '') return null;
  try { return (new DateTime($ts, new DateTimeZone('UTC')))->format('c'); }
  catch(Throwable) { return $ts; }
}
// --- helpers for media/docs (safe additions) ---
function column_exists(PDO $pdo, string $table, string $col): bool {
  $st = $pdo->prepare("SHOW COLUMNS FROM `$table` LIKE :c");
  $st->execute([':c' => $col]);
  return (bool)$st->fetch();
}

function normalize_public_path(?string $p): ?string {
  if ($p === null || $p === '') return null;
  $s = trim($p);

  // If already absolute http(s), return as-is
  if (preg_match('~^https?://~i', $s)) return $s;

  // Ensure leading slash so <base href="/public/"> doesn't break it
  if ($s[0] !== '/') $s = '/' . ltrim($s, './');

  // IMPORTANT: do NOT rewrite /data/uploads -> /uploads  (your server serves /data)
  return $s;
}


/** Choose doc column names at runtime (supports both schemas). */
function get_doc_cols(PDO $pdo): array {
  $sizeCol = column_exists($pdo, 'asset_docs', 'size_bytes') ? 'size_bytes'
           : (column_exists($pdo, 'asset_docs', 'size') ? 'size' : null);
  $ordCol  = column_exists($pdo, 'asset_docs', 'sort_order') ? 'sort_order'
           : (column_exists($pdo, 'asset_docs', 'ord') ? 'ord' : null);
  return [$sizeCol, $ordCol];
}

function clean_asset(array $a): array {
  return [
    'id'   => $a['id'] ?? null,
    'name' => trim((string)($a['name'] ?? ($a['assetName'] ?? ''))),
    'plate'=> trim((string)($a['plate'] ?? '')),
    'vin'  => strtoupper(trim((string)($a['vin'] ?? ''))),
    'odometer' => (int)($a['odometer'] ?? 0),
    'year' => isset($a['year']) && $a['year']!=='' ? (int)$a['year'] : null,
    'make' => trim((string)($a['make'] ?? '')),
    'model'=> trim((string)($a['model'] ?? '')),
    'trim' => trim((string)($a['trim'] ?? '')),
    'body' => trim((string)($a['body'] ?? '')),
    'engine' => trim((string)($a['engine'] ?? '')),
    'drivetrain' => trim((string)($a['drivetrain'] ?? '')),
    'transmission'=> trim((string)($a['transmission'] ?? '')),
    'color'=> trim((string)($a['color'] ?? '')),
    'notes'=> (string)($a['notes'] ?? ''),
    'linkedCustomerIds' => array_values(array_filter(array_map('strval', $a['linkedCustomerIds'] ?? ($a['owners'] ?? [])))),
  ];
}

function row_to_payload(array $a, array $links): array {
  return [
    'id'   => $a['id'],
    'name' => $a['name'],
    'plate'=> $a['plate'],
    'vin'  => $a['vin'],
    'odometer' => (int)$a['odometer'],
    'year' => $a['year'] !== null ? (int)$a['year'] : null,
    'make' => $a['make'],
    'model'=> $a['model'],
    'trim' => $a['trim'],
    'body' => $a['body'],
    'engine' => $a['engine'],
    'drivetrain' => $a['drivetrain'],
    'transmission'=> $a['transmission'],
    'color' => $a['color'],
    'notes' => $a['notes'],
    'linkedCustomerIds' => $links,
    'created' => iso($a['created_at'] ?? null),
    'updated' => iso($a['updated_at'] ?? null),
  ];
}

// -------------------- AUTH RULES --------------------
// GET: no CSRF required (keeps your working behavior).
// POST/DELETE: require valid session AND matching X-CSRF header.
function require_write_auth(PDO $pdo, bool $guardLoaded, ?string &$csrfOut, mixed &$userOut): void {
  if (!$guardLoaded) json_err(401, 'Unauthorized', 'Auth guard missing');
  try {
    [$user, $csrf] = require_auth($pdo);   // from _guard.php
  } catch (Throwable $e) {
    json_err(401, 'Unauthorized', $e->getMessage());
  }
  $hdr = header_csrf();
  if (!$hdr || $hdr !== $csrf) json_err(401, 'Invalid CSRF');
  $csrfOut = $csrf;
  $userOut = $user;
}

// -------------------- ROUTES --------------------
try {
 if ($method === 'GET') {
  $id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
  if ($id==='') json_err(400, 'Missing id');

  $st = $pdo->prepare("SELECT * FROM assets WHERE id=:id LIMIT 1");
  $st->execute([':id'=>$id]);
  $a = $st->fetch(PDO::FETCH_ASSOC);
  if (!$a) json_err(404, 'Not found');

  // Owner links (existing behavior)
  $lk = $pdo->prepare("SELECT customer_id FROM customer_assets_link WHERE asset_id=:id");
  $lk->execute([':id'=>$id]);
  $links = array_map(fn($x)=>$x['customer_id'], $lk->fetchAll(PDO::FETCH_ASSOC));

  // Start with your existing payload shape (no regression)
  $payload = row_to_payload($a, $links);

  // ---- Additive fields for UI compatibility ----
  $payload['assetId']   = $a['id'];                     // alias used by pages
  $payload['assetName'] = $a['name'];                   // legacy alias
  $payload['engineType']= $a['engine'];                 // your page reads engineType
  $payload['imageUrl']  = normalize_public_path($a['image_url'] ?? ''); // key fix

  // ---- Documents (optional; only if table exists) ----
  $docsOut = [];
  try {
    $hasDocs = (bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch();
    if ($hasDocs) {
      [$sizeCol, $ordCol] = get_doc_cols($pdo);
      $sel = "path, label, mime";
      if ($sizeCol) $sel .= ", `$sizeCol` AS size";
      $orderBy = $ordCol ? "`$ordCol`" : "id";
      $dq = $pdo->prepare("SELECT $sel FROM asset_docs WHERE asset_id=:id ORDER BY $orderBy, id");
      $dq->execute([':id' => $id]);
      foreach ($dq->fetchAll(PDO::FETCH_ASSOC) as $d) {
        $path  = (string)($d['path'] ?? '');
        $label = (string)($d['label'] ?? '');
        if ($label === '' && $path !== '') {
          $label = basename($path);
        }
        $docsOut[] = array_filter([
          'path' => normalize_public_path($path),
          'url'  => normalize_public_path($path), // alias for older UI
          'label'=> $label,
          'mime' => (string)($d['mime'] ?? ''),
          'size' => isset($d['size']) ? (int)$d['size'] : null,
        ], fn($v) => $v !== '' && $v !== null);
      }
    }
  } catch (Throwable $__) {}
  $payload['docs'] = $docsOut;

  echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  exit;
}


  if ($method === 'POST') {
    require_write_auth($pdo, $guardLoaded, $csrf, $user);

    $raw = file_get_contents('php://input') ?: '{}';
    $in  = json_decode($raw, true);
    if (!is_array($in)) json_err(400, 'Invalid JSON');

    $a = clean_asset($in);
    $now = now_utc();

    $isCreate = empty($a['id']);
    if ($isCreate) {
      $a['id'] = next_asset_id($pdo);
      $sql = "INSERT INTO assets
        (id, name, plate, vin, odometer, year, make, model, trim, body, engine, drivetrain, transmission, color, notes, created_at, updated_at)
      VALUES
        (:id,:name,:plate,:vin,:odometer,:year,:make,:model,:trim,:body,:engine,:drivetrain,:transmission,:color,:notes,:created_at,:updated_at)";
      $params = [
        ':id'=>$a['id'], ':name'=>$a['name'], ':plate'=>$a['plate'], ':vin'=>$a['vin'],
        ':odometer'=>$a['odometer'], ':year'=>$a['year'], ':make'=>$a['make'], ':model'=>$a['model'],
        ':trim'=>$a['trim'], ':body'=>$a['body'], ':engine'=>$a['engine'], ':drivetrain'=>$a['drivetrain'],
        ':transmission'=>$a['transmission'], ':color'=>$a['color'], ':notes'=>$a['notes'],
        ':created_at'=>$now, ':updated_at'=>$now
      ];
    } else {
      $sql = "UPDATE assets SET
        name=:name, plate=:plate, vin=:vin, odometer=:odometer, year=:year, make=:make, model=:model, trim=:trim,
        body=:body, engine=:engine, drivetrain=:drivetrain, transmission=:transmission, color=:color, notes=:notes,
        updated_at=:updated_at
      WHERE id=:id";
      $params = [
        ':id'=>$a['id'], ':name'=>$a['name'], ':plate'=>$a['plate'], ':vin'=>$a['vin'],
        ':odometer'=>$a['odometer'], ':year'=>$a['year'], ':make'=>$a['make'], ':model'=>$a['model'],
        ':trim'=>$a['trim'], ':body'=>$a['body'], ':engine'=>$a['engine'], ':drivetrain'=>$a['drivetrain'],
        ':transmission'=>$a['transmission'], ':color'=>$a['color'], ':notes'=>$a['notes'],
        ':updated_at'=>$now
      ];
    }

    $pdo->beginTransaction();
    try {
      $st = $pdo->prepare($sql);
      $st->execute($params);

      // replace owner links
      $pdo->prepare("DELETE FROM customer_assets_link WHERE asset_id=:id")->execute([':id'=>$a['id']]);
      if (!empty($a['linkedCustomerIds'])) {
        $exists = $pdo->prepare("SELECT 1 FROM customers WHERE id=:cid LIMIT 1");
        $ins    = $pdo->prepare("INSERT IGNORE INTO customer_assets_link (customer_id, asset_id) VALUES (:cid,:aid)");
        foreach ($a['linkedCustomerIds'] as $cid) {
          $exists->execute([':cid'=>$cid]);
          if ($exists->fetch()) $ins->execute([':cid'=>$cid, ':aid'=>$a['id']]);
        }
      }

      // return saved record
      $st = $pdo->prepare("SELECT * FROM assets WHERE id=:id LIMIT 1");
      $st->execute([':id'=>$a['id']]);
      $row = $st->fetch(PDO::FETCH_ASSOC);

      $lk = $pdo->prepare("SELECT customer_id FROM customer_assets_link WHERE asset_id=:id");
      $lk->execute([':id'=>$a['id']]);
      $links = array_map(fn($x)=>$x['customer_id'], $lk->fetchAll(PDO::FETCH_ASSOC));

      $pdo->commit();
      echo json_encode(row_to_payload($row,$links), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
      exit;
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) { try { $pdo->rollBack(); } catch (Throwable $__) {} }
      json_err(500, 'Write failed', $e->getMessage());
    }
  }

  if ($method === 'DELETE') {
    require_write_auth($pdo, $guardLoaded, $csrf, $user);

    $id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
    if ($id==='') json_err(400, 'Missing id');

    try {
      $pdo->beginTransaction();
      $pdo->prepare("DELETE FROM customer_assets_link WHERE asset_id=:id")->execute([':id'=>$id]);
      $pdo->prepare("DELETE FROM assets WHERE id=:id")->execute([':id'=>$id]);
      $pdo->commit();
      echo json_encode(['ok'=>true,'id'=>$id], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
      exit;
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) { try { $pdo->rollBack(); } catch (Throwable $__) {} }
      json_err(500, 'Delete failed', $e->getMessage());
    }
  }

  json_err(405, 'Method not allowed');
} catch (Throwable $e) {
  json_err(500, 'Server error', $e->getMessage());
}
