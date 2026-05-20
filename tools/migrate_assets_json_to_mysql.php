<?php
// One-time importer: /data/assets.json -> MySQL (assets + customer links + docs)
// Web: ?confirm=1 [&dry_run=1]   CLI: php tools/migrate_assets_json_to_mysql.php --confirm [--dry_run]
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

require __DIR__ . '/../api/db.php';

$IS_CLI = (php_sapi_name() === 'cli');
$CONFIRM = $IS_CLI ? in_array('--confirm', $argv ?? [], true) : (($_GET['confirm'] ?? '') === '1');
$DRY_RUN = $IS_CLI ? in_array('--dry_run', $argv ?? [], true) : (isset($_GET['dry_run']) || isset($_GET['dry-run']));

function out($obj, int $code=200){ http_response_code($code); echo json_encode($obj, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE); exit; }

$paths = [__DIR__.'/../data/assets.json', __DIR__.'/../../data/assets.json', __DIR__.'/../public/data/assets.json'];
$jsonPath = null; foreach ($paths as $p) if (file_exists($p)) { $jsonPath = $p; break; }
if (!$jsonPath) out(['error'=>'assets.json not found','looked_in'=>$paths], 500);

$raw = file_get_contents($jsonPath); if ($raw === false) out(['error'=>'Failed to read assets.json','path'=>$jsonPath], 500);
$decoded = json_decode($raw, true);
if (!is_array($decoded)) out(['error'=>'Invalid JSON (expected array or object)','path'=>$jsonPath], 500);

// normalize (allow list or object keyed by VEH-####)
$isList = array_keys($decoded) === range(0, count($decoded)-1);
$records = $isList ? $decoded : array_map(function($k,$v){ if(is_array($v)) $v['__keyId']=(string)$k; return $v; }, array_keys($decoded), $decoded);

if (!$CONFIRM) {
  $ids=[]; foreach ($records as $r){ $ids[] = (string)($r['id'] ?? $r['assetId'] ?? $r['assetID'] ?? $r['asset_id'] ?? $r['__keyId'] ?? ''); }
  out(['note'=>'No-op. Append ?confirm=1 (or --confirm) to import.','path'=>$jsonPath,'count'=>count($records),'ids'=>$ids]);
}

$pdo = db();

// Ensure structures exist (in case migrations weren’t run)
$ddl = [
  "CREATE TABLE IF NOT EXISTS assets (
    id            VARCHAR(16)  NOT NULL,
    name          VARCHAR(200) NOT NULL DEFAULT '',
    plate         VARCHAR(32)  NOT NULL DEFAULT '',
    plate_state   VARCHAR(10)  NOT NULL DEFAULT '',
    vin           VARCHAR(32)  NOT NULL DEFAULT '',
    odometer      INT UNSIGNED NOT NULL DEFAULT 0,
    unit_no       VARCHAR(50)  NOT NULL DEFAULT '',
    year          SMALLINT UNSIGNED NULL,
    make          VARCHAR(100) NOT NULL DEFAULT '',
    model         VARCHAR(100) NOT NULL DEFAULT '',
    trim          VARCHAR(100) NOT NULL DEFAULT '',
    body          VARCHAR(100) NOT NULL DEFAULT '',
    engine        VARCHAR(100) NOT NULL DEFAULT '',
    drivetrain    VARCHAR(50)  NOT NULL DEFAULT '',
    transmission  VARCHAR(50)  NOT NULL DEFAULT '',
    color         VARCHAR(50)  NOT NULL DEFAULT '',
    fuel          VARCHAR(20)  NOT NULL DEFAULT '',
    image_url     VARCHAR(500) NULL DEFAULT NULL,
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
  "CREATE TABLE IF NOT EXISTS customer_assets_link (
    customer_id  VARCHAR(16) NOT NULL,
    asset_id     VARCHAR(32) NOT NULL,
    PRIMARY KEY (customer_id, asset_id),
    KEY idx_cal_asset (asset_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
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
    KEY idx_asset_docs_sort (sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "CREATE TABLE IF NOT EXISTS sequences (name VARCHAR(64) PRIMARY KEY, value INT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
];
foreach ($ddl as $sql) { $pdo->exec($sql); }

// statements
$upsert = $pdo->prepare("
  INSERT INTO assets
    (id, name, plate, plate_state, vin, odometer, unit_no, year, make, model, trim, body, engine, drivetrain, transmission, color, fuel, image_url, notes, created_at, updated_at)
  VALUES
    (:id,:name,:plate,:plate_state,:vin,:odometer,:unit_no,:year,:make,:model,:trim,:body,:engine,:drivetrain,:transmission,:color,:fuel,:image_url,:notes,:created_at,:updated_at)
  ON DUPLICATE KEY UPDATE
    name=VALUES(name), plate=VALUES(plate), plate_state=VALUES(plate_state), vin=VALUES(vin),
    odometer=VALUES(odometer), unit_no=VALUES(unit_no), year=VALUES(year), make=VALUES(make), model=VALUES(model), trim=VALUES(trim),
    body=VALUES(body), engine=VALUES(engine), drivetrain=VALUES(drivetrain), transmission=VALUES(transmission),
    color=VALUES(color), fuel=VALUES(fuel), image_url=VALUES(image_url), notes=VALUES(notes), updated_at=VALUES(updated_at)
");

$delLinks = $pdo->prepare("DELETE FROM customer_assets_link WHERE asset_id=:aid");
$insLink  = $pdo->prepare("INSERT IGNORE INTO customer_assets_link (customer_id, asset_id) VALUES (:cid,:aid)");
$customerExists = $pdo->prepare("SELECT 1 FROM customers WHERE id=:cid LIMIT 1");

$delDocs = $pdo->prepare("DELETE FROM asset_docs WHERE asset_id=:aid");
$insDoc  = $pdo->prepare("INSERT INTO asset_docs (asset_id, path, label, mime, size_bytes, sort_order, created_at, updated_at)
                           VALUES (:aid,:path,:label,:mime,:size,:ord,:c,:u)");

$imported=0; $failed=0; $start=microtime(true);
$pdo->beginTransaction();
try {
  $ordDefault = 0;
  foreach ($records as $a) {
    $id = (string)($a['id'] ?? $a['assetId'] ?? $a['assetID'] ?? $a['asset_id'] ?? $a['__keyId'] ?? '');
    if ($id === '') { $failed++; continue; }

    // JSON fields (your file): engineType, plateState, fuel, unitNo, imageUrl, docs[]
    $name = trim((string)($a['name'] ?? ($a['assetName'] ?? '')));
    $plate= trim((string)($a['plate'] ?? ''));
    $plateState = trim((string)($a['plateState'] ?? ''));
    $vin  = strtoupper(trim((string)($a['vin'] ?? '')));
    $odo  = (int)((string)($a['odometer'] ?? '0'));
    $unitNo = trim((string)($a['unitNo'] ?? ''));
    $year = ($a['year'] ?? '') !== '' ? (int)$a['year'] : null;
    $make = trim((string)($a['make'] ?? ''));
    $model= trim((string)($a['model'] ?? ''));
    $trim = trim((string)($a['trim'] ?? ''));
    $body = trim((string)($a['body'] ?? ''));
    $engine= trim((string)($a['engine'] ?? ($a['engineType'] ?? '')));
    $drive= trim((string)($a['drivetrain'] ?? ''));
    $trans= trim((string)($a['transmission'] ?? ''));
    $color= trim((string)($a['color'] ?? ''));
    $fuel = trim((string)($a['fuel'] ?? ''));
    $imageUrl = isset($a['imageUrl']) && $a['imageUrl'] !== '' ? (string)$a['imageUrl'] : null;
    $notes= (string)($a['notes'] ?? '');

    $created = gmdate('Y-m-d H:i:s', strtotime($a['created'] ?? ($a['createdAt'] ?? 'now')));
    $updated = gmdate('Y-m-d H:i:s', strtotime($a['updated'] ?? ($a['updatedAt'] ?? 'now')));

    $upsert->execute([
      ':id'=>$id, ':name'=>$name, ':plate'=>$plate, ':plate_state'=>$plateState, ':vin'=>$vin,
      ':odometer'=>$odo, ':unit_no'=>$unitNo, ':year'=>$year, ':make'=>$make, ':model'=>$model,
      ':trim'=>$trim, ':body'=>$body, ':engine'=>$engine, ':drivetrain'=>$drive, ':transmission'=>$trans,
      ':color'=>$color, ':fuel'=>$fuel, ':image_url'=>$imageUrl, ':notes'=>$notes,
      ':created_at'=>$created, ':updated_at'=>$updated
    ]);
    $imported++;

    // links: prefer linkedCustomerIds; else single customerId
    $delLinks->execute([':aid'=>$id]);
    $linked = $a['linkedCustomerIds'] ?? null;
    if ($linked === null && isset($a['customerId']) && $a['customerId']) $linked = [(string)$a['customerId']];
    foreach ((array)$linked as $cid) {
      $cid = trim((string)$cid); if ($cid==='') continue;
      $customerExists->execute([':cid'=>$cid]);
      if ($customerExists->fetch()) $insLink->execute([':cid'=>$cid, ':aid'=>$id]);
    }

    // docs: store multiple paths; keep files in /data, we just store the given paths
    $delDocs->execute([':aid'=>$id]);
    $docs = (array)($a['docs'] ?? []);
    $ord = 0;
    foreach ($docs as $d) {
      // allow either string paths or {path,label,mime,size}
      $path = is_array($d) ? (string)($d['path'] ?? '') : (string)$d;
      if ($path === '') continue;
      $label = is_array($d) ? (string)($d['label'] ?? '') : '';
      $mime  = is_array($d) ? (string)($d['mime']  ?? '') : '';
      $size  = is_array($d) && isset($d['size']) ? (int)$d['size'] : null;

      // if you want enforced relative paths, add a sanitizer here
      $insDoc->execute([
        ':aid'=>$id, ':path'=>$path, ':label'=>$label, ':mime'=>$mime, ':size'=>$size,
        ':ord'=>$ord++, ':c'=>$created, ':u'=>$updated
      ]);
    }
  }

  // align 'assets' sequence
  $maxRow = $pdo->query("SELECT MAX(CAST(SUBSTRING_INDEX(id,'-',-1) AS UNSIGNED)) n FROM assets")->fetch();
  $next   = max(1, ((int)($maxRow['n'] ?? 0)) + 1);
  $aseqPath = __DIR__ . '/../data/assets-seq.txt';
  if (file_exists($aseqPath)) $next = max($next, (int)trim(file_get_contents($aseqPath)));
  $pdo->prepare("INSERT INTO sequences (name,value) VALUES ('assets',:v)
                 ON DUPLICATE KEY UPDATE value = GREATEST(value, VALUES(value), :v)")
      ->execute([':v'=>$next]);

  $pdo->commit();
} catch (Throwable $e) {
  if ($pdo->inTransaction()) $pdo->rollBack();
  out(['error'=>'Import failed','detail'=>$e->getMessage()], 500);
}

$ms = (int)round((microtime(true)-$start)*1000);
out(['ok'=>true,'path'=>$jsonPath,'imported'=>$imported,'failed'=>$failed,'elapsed_ms'=>$ms]);
