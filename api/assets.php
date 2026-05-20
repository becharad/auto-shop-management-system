<?php
// /api/assets.php  (LIST + VERSION + CREATE/UPDATE + MEDIA + DOC DELETE)
// Matches schema:
//  - assets(id VARCHAR(32), plate_state, unit_no, fuel, image_url, ...)
//  - customer_assets_link(asset_id, customer_id)
//  - asset_docs(asset_id, path, label, mime, size_bytes, sort_order, ...)
//  - sequences(name PRIMARY KEY, value INT)

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Vary: Cookie');

header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-CSRF');

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
  http_response_code(204);
  exit;
}

require __DIR__ . '/db.php';
$pdo = db();

require __DIR__ . '/_guard.php';
[$user, $csrf] = require_auth($pdo);

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

// ---------------- fallback helpers ----------------
if (!function_exists('now_utc')) {
  function now_utc(): string {
    $dt = new DateTime('now', new DateTimeZone('UTC'));
    return $dt->format('Y-m-d H:i:s');
  }
}
if (!function_exists('iso8601_utc')) {
  function iso8601_utc($dt): string {
    if (!$dt) return '';
    try {
      $d = new DateTime((string)$dt, new DateTimeZone('UTC'));
      return $d->format('c');
    } catch (Throwable $e) {
      return (string)$dt;
    }
  }
}

// ---------------- basic utils ----------------
function first_non_empty(array $candidates) {
  foreach ($candidates as $v) {
    if (is_string($v)) {
      $v = trim($v);
      if ($v !== '') return $v;
    } elseif ($v !== null) {
      return $v;
    }
  }
  return null;
}
function filename_from_path($p) {
  $b = trim((string)basename((string)$p));
  return $b !== '' ? $b : 'file';
}

function column_exists(PDO $pdo, string $table, string $col): bool {
  $st = $pdo->prepare("SHOW COLUMNS FROM `$table` LIKE :c");
  $st->execute([':c'=>$col]);
  return (bool)$st->fetch();
}
function table_exists(PDO $pdo, string $table): bool {
  try {
    return (bool)$pdo->query("SHOW TABLES LIKE ".$pdo->quote($table))->fetch();
  } catch (Throwable $e) { return false; }
}

function get_doc_cols(PDO $pdo): array {
  $sizeCol = column_exists($pdo,'asset_docs','size_bytes') ? 'size_bytes'
           : (column_exists($pdo,'asset_docs','size') ? 'size' : null);
  $ordCol  = column_exists($pdo,'asset_docs','sort_order') ? 'sort_order'
           : (column_exists($pdo,'asset_docs','ord') ? 'ord' : null);
  return [$sizeCol, $ordCol];
}

// ---------------- normalize owners/docs ----------------
function normalize_owner_ids($raw): array {
  $out = [];
  $add = function($val) use (&$out) {
    if ($val === null) return;
    if (is_string($val) || is_numeric($val)) {
      foreach (explode(',', (string)$val) as $part) {
        $p = trim($part);
        if ($p !== '') $out[$p]=true;
      }
      return;
    }
    if (is_array($val)) {
      $cand = first_non_empty([
        $val['id'] ?? null,
        $val['customerId'] ?? null,
        $val['customer_id'] ?? null,
        $val['custId'] ?? null,
        $val['value'] ?? null,
      ]);
      if ($cand !== null) {
        $s = trim((string)$cand);
        if ($s !== '') $out[$s]=true;
      }
    }
  };

  if (is_array($raw)) foreach ($raw as $item) $add($item);
  else $add($raw);

  return array_values(array_keys($out));
}

function normalize_docs_array($docsRaw): array {
  $docs = [];
  foreach ((array)$docsRaw as $d) {
    if (is_string($d)) {
      $p = trim($d);
      if ($p !== '') {
        $docs[] = ['path'=>$p,'label'=>filename_from_path($p),'mime'=>'','size'=>null];
      }
      continue;
    }
    if (!is_array($d)) continue;

    $path = first_non_empty([
      $d['path'] ?? null,
      $d['url'] ?? null,
      $d['file'] ?? null,
      $d['filePath'] ?? null,
      $d['uploadPath'] ?? null,
      $d['href'] ?? null,
    ]);
    $p = trim((string)($path ?? ''));
    if ($p === '') continue;

    $label = first_non_empty([$d['label'] ?? null,$d['name'] ?? null,$d['filename'] ?? null]);
    if ($label === null || trim((string)$label) === '') $label = filename_from_path($p);

    $docs[] = [
      'path'=>$p,
      'label'=>trim((string)$label),
      'mime'=>trim((string)($d['mime'] ?? ($d['type'] ?? ''))),
      'size'=>isset($d['size']) ? (int)$d['size'] : (isset($d['bytes']) ? (int)$d['bytes'] : null),
    ];
  }
  return $docs;
}

function clean_asset_input(array $a): array {
  $ownersRaw =
    $a['linkedCustomerIds'] ??
    ($a['owners'] ??
      ($a['customerIds'] ??
        ($a['linkedCustomers'] ??
          ($a['customers'] ??
            (array_key_exists('customerId',$a) ? [$a['customerId']] : [])))));

  $ownerIds = normalize_owner_ids($ownersRaw);
  $docs = normalize_docs_array($a['docs'] ?? []);

  return [
    'id' => $a['id'] ?? ($a['assetId'] ?? ($a['vehId'] ?? ($a['vehicleId'] ?? ($a['asset_id'] ?? null)))),
    'name' => trim((string)($a['name'] ?? ($a['assetName'] ?? ''))),
    'plate' => trim((string)($a['plate'] ?? '')),
    'plateState' => trim((string)($a['plateState'] ?? '')),
    'vin' => strtoupper(trim((string)($a['vin'] ?? ''))),
    'odometer' => (int)($a['odometer'] ?? 0),
    'unitNo' => trim((string)($a['unitNo'] ?? '')),
    'year' => (isset($a['year']) && $a['year'] !== '') ? (int)$a['year'] : null,
    'make' => trim((string)($a['make'] ?? '')),
    'model' => trim((string)($a['model'] ?? '')),
    'trim' => trim((string)($a['trim'] ?? '')),
    'body' => trim((string)($a['body'] ?? '')),
    'engine' => trim((string)($a['engine'] ?? ($a['engineType'] ?? ''))),
    'drivetrain' => trim((string)($a['drivetrain'] ?? '')),
    'transmission' => trim((string)($a['transmission'] ?? '')),
    'color' => trim((string)($a['color'] ?? '')),
    'fuel' => trim((string)($a['fuel'] ?? '')),
    'imageUrl' => ($a['imageUrl'] ?? '') !== '' ? (string)$a['imageUrl'] : null,
    'notes' => (string)($a['notes'] ?? ''),
    'linkedCustomerIds' => $ownerIds,
    'docs' => $docs,
  ];
}

function asset_row_to_payload(array $a, array $links, array $docs): array {
  $docsOut = [];
  foreach ($docs as $d) {
    $path = (string)($d['path'] ?? '');
    $label = (string)($d['label'] ?? '');
    if ($label === '' && $path !== '') $label = filename_from_path($path);
    $docsOut[] = array_filter([
      'path'=>$path,'label'=>$label,'mime'=>$d['mime'] ?? '','size'=>$d['size'] ?? null
    ], fn($v)=>$v!=='' && $v!==null);
  }

  return [
    'id'=>$a['id'],
    'assetId'=>$a['id'],
    'name'=>$a['name'],
    'assetName'=>$a['name'],
    'plate'=>$a['plate'] ?? '',
    'plateState'=>$a['plate_state'] ?? '',
    'vin'=>$a['vin'] ?? '',
    'odometer'=>(int)($a['odometer'] ?? 0),
    'unitNo'=>$a['unit_no'] ?? '',
    'year'=>$a['year'] !== null ? (int)$a['year'] : null,
    'make'=>$a['make'] ?? '',
    'model'=>$a['model'] ?? '',
    'trim'=>$a['trim'] ?? '',
    'body'=>$a['body'] ?? '',
    'engine'=>$a['engine'] ?? '',
    'drivetrain'=>$a['drivetrain'] ?? '',
    'transmission'=>$a['transmission'] ?? '',
    'color'=>$a['color'] ?? '',
    'fuel'=>$a['fuel'] ?? '',
    'imageUrl'=>$a['image_url'] ?? null,
    'notes'=>$a['notes'] ?? '',
    'docs'=>$docsOut,
    'linkedCustomerIds'=>$links,
    'owners'=>$links,
    'created'=>iso8601_utc($a['created_at'] ?? null),
    'updated'=>iso8601_utc($a['updated_at'] ?? null),
  ];
}

// ---------------- sequences-based ID ----------------
// IMPORTANT: db.php may already define next_asset_id / ensure_assets_seq_at_least.
// Guard to avoid fatal redeclare.

// ---------- ID / SEQUENCE (local names to avoid collisions with db.php) ----------
// Your schema uses `sequences(name,value)`. We DO NOT declare next_asset_id()
// here because db.php already does and PHP will fatal on redeclare.

if (!function_exists('rp_next_asset_id')) {
  /**
   * Generate next asset id as VEH-0001 style using sequences table when present.
   * Must be called inside a transaction.
   */
  function rp_next_asset_id(PDO $pdo): string {
    $prefix = 'VEH-';

    try {
      $hasSequences = (bool)$pdo->query("SHOW TABLES LIKE 'sequences'")->fetch();
      if ($hasSequences) {
        // Ensure row exists
        $pdo->exec("INSERT INTO sequences (name, value)
                    VALUES ('assets', 1)
                    ON DUPLICATE KEY UPDATE value=value");

        // Lock row
        $st = $pdo->prepare("SELECT value FROM sequences WHERE name='assets' FOR UPDATE");
        $st->execute();
        $n = (int)($st->fetchColumn() ?: 1);
        if ($n < 1) $n = 1;

        // Increment
        $upd = $pdo->prepare("UPDATE sequences SET value=:v WHERE name='assets'");
        $upd->execute([':v' => $n + 1]);

        return $prefix . str_pad((string)$n, 4, '0', STR_PAD_LEFT);
      }
    } catch (Throwable $__) {
      // fall through to MAX-based fallback
    }

    // Fallback: derive from assets max
    $mx = 0;
    try {
      $mx = (int)($pdo->query(
        "SELECT MAX(CAST(SUBSTRING(id, 5) AS UNSIGNED))
         FROM assets WHERE id LIKE 'VEH-%'"
      )->fetchColumn() ?: 0);
    } catch (Throwable $__) {}

    $n = $mx + 1;
    return $prefix . str_pad((string)$n, 4, '0', STR_PAD_LEFT);
  }
}

if (!function_exists('rp_bump_assets_sequence')) {
  /**
   * Ensure sequences('assets') >= $minNext.
   * Safe no-op if sequences table missing.
   * Must be called inside a transaction.
   */
  function rp_bump_assets_sequence(PDO $pdo, int $minNext): void {
    if ($minNext < 1) return;

    try {
      $hasSequences = (bool)$pdo->query("SHOW TABLES LIKE 'sequences'")->fetch();
      if (!$hasSequences) return;

      $pdo->exec("INSERT INTO sequences (name, value)
                  VALUES ('assets', 1)
                  ON DUPLICATE KEY UPDATE value=value");

      $st = $pdo->prepare("SELECT value FROM sequences WHERE name='assets' FOR UPDATE");
      $st->execute();
      $curr = (int)($st->fetchColumn() ?: 1);

      if ($curr < $minNext) {
        $pdo->prepare("UPDATE sequences SET value=:v WHERE name='assets'")
            ->execute([':v' => $minNext]);
      }
    } catch (Throwable $__) {
      // ignore
    }
  }
}
// ---------- END ID / SEQUENCE ----------


// =======================================================
// ======================= POST ==========================
// =======================================================
if ($method === "POST") {
  $raw = file_get_contents("php://input") ?: "";
  $in = $raw !== "" ? json_decode($raw, true) : null;
  if (!is_array($in)) { $in = $_POST; }
  if (!is_array($in)) {
    http_response_code(400);
    echo json_encode(["error" => "Invalid JSON"]);
    exit;
  }

  $action = (string)($in['action'] ?? '');

  // ---------- MEDIA-ONLY SHORT-CIRCUIT ----------
  if ($action === 'media') {
    $id = trim((string)first_non_empty([
      $in['assetId'] ?? null,
      $in['id'] ?? null,
    ]));
    $id = substr($id, 0, 32);

    if ($id === '') {
      http_response_code(400);
      echo json_encode(['error' => 'Missing id']);
      exit;
    }

    $pdo->beginTransaction();
    try {
      if (isset($in['imageUrl'])) {
        $imgCol = column_exists($pdo,'assets','image_url') ? 'image_url'
                 : (column_exists($pdo,'assets','image') ? 'image' : null);
        if ($imgCol !== null) {
          $st = $pdo->prepare("UPDATE assets SET `$imgCol`=:u, updated_at=NOW() WHERE id=:id");
          $st->execute([':u' => (string)$in['imageUrl'], ':id' => $id]);
        }
      }

      $appendDocs = normalize_docs_array($in['appendDocs'] ?? ($in['docsAppend'] ?? []));
      $hasDocs = (bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch();
      if ($hasDocs && !empty($appendDocs)) {
        [$sizeCol, $ordCol] = get_doc_cols($pdo);

        $cols = "asset_id, path, label, mime";
        $vals = ":aid, :path, :label, :mime";
        if ($sizeCol) { $cols .= ", `$sizeCol`"; $vals .= ", :size"; }
        if ($ordCol)  { $cols .= ", `$ordCol`";  $vals .= ", :ord";  }
        $cols .= ", created_at, updated_at";
        $vals .= ", :c, :u";

        $ins = $pdo->prepare("INSERT INTO asset_docs($cols) VALUES ($vals)");
        foreach ($appendDocs as $d) {
          $path = substr((string)$d['path'], 0, 512);
          if ($path === '') continue;
          $label = (string)($d['label'] ?? '');
          if ($label === '') $label = filename_from_path($path);

          $params = [
            ':aid' => $id,
            ':path' => $path,
            ':label' => $label,
            ':mime' => (string)($d['mime'] ?? ''),
            ':c' => now_utc(),
            ':u' => now_utc(),
          ];
          if ($sizeCol) $params[':size'] = is_numeric($d['size'] ?? null) ? (int)$d['size'] : null;
          if ($ordCol)  $params[':ord']  = 9999;

          $ins->execute($params);
        }
      }

      $pdo->commit();

      $st = $pdo->prepare("SELECT * FROM assets WHERE id=:id LIMIT 1");
      $st->execute([":id" => $id]);
      $row = $st->fetch(PDO::FETCH_ASSOC) ?: ['id'=>$id];

      $links = [];
      if ((bool)$pdo->query("SHOW TABLES LIKE 'customer_assets_link'")->fetch()) {
        $lk = $pdo->prepare("SELECT customer_id FROM customer_assets_link WHERE asset_id=:id");
        $lk->execute([":id" => $id]);
        $links = array_map(fn($x)=>$x["customer_id"], $lk->fetchAll(PDO::FETCH_ASSOC));
      }

      $docs = [];
      if ((bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch()) {
        [$sizeCol, $ordCol] = get_doc_cols($pdo);
        $selCols = "path, label, mime";
        if ($sizeCol) $selCols .= ", `$sizeCol` AS size";
        $ordClause = $ordCol ? "`$ordCol`" : "id";
        $dq = $pdo->prepare("SELECT $selCols FROM asset_docs WHERE asset_id=:id ORDER BY $ordClause, id");
        $dq->execute([":id" => $id]);
        $docs = $dq->fetchAll(PDO::FETCH_ASSOC) ?: [];
      }

      echo json_encode(asset_row_to_payload($row, $links, $docs), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
      exit;

    } catch (Throwable $e) {
      if ($pdo->inTransaction()) { try { $pdo->rollBack(); } catch (Throwable $__) {} }
      http_response_code(500);
      echo json_encode(['error'=>'media-update-failed','detail'=>$e->getMessage()]);
      exit;
    }
  }
  // ---------- END MEDIA-ONLY ----------

  // Preserve explicit original id (rename support)
  $originalId = first_non_empty([
    $in["originalId"] ?? null,
    $in["prevId"] ?? null,
    $in["oldId"] ?? null,
    $in["idOriginal"] ?? null,
  ]);
  $originalId = substr(trim((string)($originalId ?? "")), 0, 32);

  $a = clean_asset_input($in);

  // Normalize id to scalar string
  if (is_array(($a['id'] ?? null))) {
    $cand = first_non_empty([
      $a['id']['id'] ?? null,
      $a['id']['value'] ?? null,
      $a['id']['assetId'] ?? null,
      $a['id'][0] ?? null,
    ]);
    $a['id'] = (string)($cand ?? '');
  }
  $candidateId = substr(trim((string)($a['id'] ?? '')), 0, 32);

  $looksPlaceholder =
    $candidateId === '' ||
    preg_match('/^(new|temp)$/i', $candidateId) ||
    preg_match('/^0+$/', $candidateId) ||
    preg_match('/^VEH-0+$/i', $candidateId);

  $exists = function(string $id) use ($pdo): bool {
    if ($id === '') return false;
    $st = $pdo->prepare("SELECT id FROM assets WHERE id=:id LIMIT 1");
    $st->execute([':id'=>$id]);
    return (bool)$st->fetch();
  };

  $updateKey = $originalId !== '' ? $originalId : $candidateId;
  $hasUpdateRow = $exists($updateKey);
  $hasCandidate = (!$looksPlaceholder && $exists($candidateId));

  $isCreate = !$hasUpdateRow && ($looksPlaceholder || !$hasCandidate);

  $pdo->beginTransaction();
  try {
    $now = now_utc();

    // Optional cols detection
    $has_plate_state = column_exists($pdo, 'assets', 'plate_state');
    $has_unit_no     = column_exists($pdo, 'assets', 'unit_no');
    $has_fuel        = column_exists($pdo, 'assets', 'fuel');
    $has_image_url   = column_exists($pdo, 'assets', 'image_url');

    if ($isCreate) {
      // -------- CREATE --------
      if ($candidateId !== '' && !$looksPlaceholder && !$exists($candidateId)) {
        $a['id'] = $candidateId;
        if (preg_match('/^VEH-(\d{1,})$/i', $a['id'], $m)) {
          rp_bump_assets_sequence($pdo, (int)$m[1] + 1);
        }
      } else {
        // Prefer db.php generator if present, else sequences-based local
        if (function_exists('next_asset_id')) {
          $a['id'] = next_asset_id($pdo);
        } else {
          $a['id'] = rp_next_asset_id($pdo);
        }
      }

      $cols = [
        'id','name','plate','vin','odometer','year','make','model','trim','body','engine',
        'drivetrain','transmission','color','notes','created_at','updated_at'
      ];
      $vals = [
        ':id',':name',':plate',':vin',':odometer',':year',':make',':model',':trim',':body',':engine',
        ':drivetrain',':transmission',':color',':notes',':created_at',':updated_at'
      ];
      $params = [
        ':id' => $a['id'],
        ':name' => $a['name'],
        ':plate' => $a['plate'],
        ':vin' => $a['vin'],
        ':odometer' => $a['odometer'],
        ':year' => $a['year'],
        ':make' => $a['make'],
        ':model' => $a['model'],
        ':trim' => $a['trim'],
        ':body' => $a['body'],
        ':engine' => $a['engine'],
        ':drivetrain' => $a['drivetrain'],
        ':transmission' => $a['transmission'],
        ':color' => $a['color'],
        ':notes' => $a['notes'],
        ':created_at' => $now,
        ':updated_at' => $now,
      ];

      if ($has_plate_state) { $cols[]='plate_state'; $vals[]=':plate_state'; $params[':plate_state']=$a['plateState']; }
      if ($has_unit_no)     { $cols[]='unit_no';     $vals[]=':unit_no';     $params[':unit_no']=$a['unitNo']; }
      if ($has_fuel)        { $cols[]='fuel';        $vals[]=':fuel';        $params[':fuel']=$a['fuel']; }
      if ($has_image_url)   { $cols[]='image_url';   $vals[]=':image_url';   $params[':image_url']=$a['imageUrl']; }

      $sql = "INSERT INTO assets (".implode(',',$cols).") VALUES (".implode(',',$vals).")";
      $pdo->prepare($sql)->execute($params);

    } else {
      // -------- UPDATE / RENAME --------
      $oldId = substr($updateKey, 0, 32);
      $newId = (!$looksPlaceholder && $candidateId !== '') ? $candidateId : $oldId;
      $renaming = strtoupper($newId) !== strtoupper($oldId);

      $set = [
        'name=:name','plate=:plate','vin=:vin','odometer=:odometer','year=:year',
        'make=:make','model=:model','trim=:trim','body=:body','engine=:engine',
        'drivetrain=:drivetrain','transmission=:transmission','color=:color',
        'notes=:notes','updated_at=:updated_at'
      ];
      $params = [
        ':name'=>$a['name'], ':plate'=>$a['plate'], ':vin'=>$a['vin'], ':odometer'=>$a['odometer'],
        ':year'=>$a['year'], ':make'=>$a['make'], ':model'=>$a['model'], ':trim'=>$a['trim'],
        ':body'=>$a['body'], ':engine'=>$a['engine'], ':drivetrain'=>$a['drivetrain'],
        ':transmission'=>$a['transmission'], ':color'=>$a['color'], ':notes'=>$a['notes'],
        ':updated_at'=>$now
      ];

      if ($has_plate_state) { $set[]='plate_state=:plate_state'; $params[':plate_state']=$a['plateState']; }
      if ($has_unit_no)     { $set[]='unit_no=:unit_no';         $params[':unit_no']=$a['unitNo']; }
      if ($has_fuel)        { $set[]='fuel=:fuel';              $params[':fuel']=$a['fuel']; }
      if ($has_image_url)   { $set[]='image_url=:image_url';    $params[':image_url']=$a['imageUrl']; }

      if ($renaming) {
        $sql = "UPDATE assets SET id=:new_id, ".implode(',',$set)." WHERE id=:old_id";
        $params[':new_id']=$newId; $params[':old_id']=$oldId;
        $pdo->prepare($sql)->execute($params);

        if ((bool)$pdo->query("SHOW TABLES LIKE 'customer_assets_link'")->fetch()) {
          $pdo->prepare("UPDATE customer_assets_link SET asset_id=:new WHERE asset_id=:old")
              ->execute([":new"=>$newId, ":old"=>$oldId]);
        }
        if ((bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch()) {
          $pdo->prepare("UPDATE asset_docs SET asset_id=:new WHERE asset_id=:old")
              ->execute([":new"=>$newId, ":old"=>$oldId]);
        }

        $a['id']=$newId;
      } else {
        $sql = "UPDATE assets SET ".implode(',',$set)." WHERE id=:id";
        $params[':id']=$oldId;
        $pdo->prepare($sql)->execute($params);
        $a['id']=$oldId;
      }
    }

    // ---------------- OWNERS ----------------
    $aid = substr((string)$a['id'], 0, 32);
    $hasLinkTable = (bool)$pdo->query("SHOW TABLES LIKE 'customer_assets_link'")->fetch();

    if ($hasLinkTable) {
      $ownersKeysPresent =
        array_key_exists('linkedCustomerIds',$in) ||
        array_key_exists('owners',$in) ||
        array_key_exists('customerIds',$in) ||
        array_key_exists('linkedCustomers',$in) ||
        array_key_exists('customers',$in);

      $customerIdPresent = array_key_exists('customerId',$in) && trim((string)$in['customerId']) !== '';

      $curr = [];
      $q = $pdo->prepare("SELECT customer_id FROM customer_assets_link WHERE asset_id=:id");
      $q->execute([':id'=>$aid]);
      foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $r) $curr[$r['customer_id']]=true;

      if ($ownersKeysPresent) {
        $ownersRaw =
          $in['linkedCustomerIds']
            ?? ($in['owners']
              ?? ($in['customerIds']
                ?? ($in['linkedCustomers']
                  ?? ($in['customers'] ?? []))));

        $next = normalize_owner_ids($ownersRaw);

        foreach ($curr as $cid=>$_) {
          if (!in_array($cid,$next,true)) {
            $pdo->prepare("DELETE FROM customer_assets_link WHERE asset_id=:aid AND customer_id=:cid")
                ->execute([':aid'=>$aid, ':cid'=>$cid]);
          }
        }

        $custExists = $pdo->prepare("SELECT 1 FROM customers WHERE id=:cid LIMIT 1");
        $linkExists = $pdo->prepare("SELECT 1 FROM customer_assets_link WHERE asset_id=:aid AND customer_id=:cid LIMIT 1");
        $linkInsert = $pdo->prepare("INSERT INTO customer_assets_link(asset_id, customer_id) VALUES (:aid,:cid)");

        foreach ($next as $cid) {
          $custExists->execute([':cid'=>$cid]);
          if (!$custExists->fetch()) continue;

          $linkExists->execute([':aid'=>$aid, ':cid'=>$cid]);
          if (!$linkExists->fetch()) $linkInsert->execute([':aid'=>$aid, ':cid'=>$cid]);
        }

      } elseif ($customerIdPresent) {
        $cid = trim((string)$in['customerId']);
        $custExists = $pdo->prepare("SELECT 1 FROM customers WHERE id=:cid LIMIT 1");
        $custExists->execute([':cid'=>$cid]);

        if ($custExists->fetch()) {
          $linkExists = $pdo->prepare("SELECT 1 FROM customer_assets_link WHERE asset_id=:aid AND customer_id=:cid LIMIT 1");
          $linkExists->execute([':aid'=>$aid, ':cid'=>$cid]);
          if (!$linkExists->fetch()) {
            $pdo->prepare("INSERT INTO customer_assets_link(asset_id, customer_id) VALUES (:aid,:cid)")
                ->execute([':aid'=>$aid, ':cid'=>$cid]);
          }
        }
      }
    }
    // -------------- END OWNERS --------------

    // ---------------- DOCS ----------------
    $hasDocsTable = (bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch();
    if ($hasDocsTable) {
      [$sizeCol, $ordCol] = get_doc_cols($pdo);

      $docsReplace = normalize_docs_array($in['docs'] ?? []);
      $appendDocs  = normalize_docs_array($in['docsAppend'] ?? ($in['appendDocs'] ?? []));

      $insertDocs = function(array $docs, int $startOrd) use ($pdo,$aid,$sizeCol,$ordCol,$now) {
        $cols = "asset_id, path, label, mime";
        $vals = ":aid, :path, :label, :mime";
        if ($sizeCol) { $cols .= ", `$sizeCol`"; $vals .= ", :size"; }
        if ($ordCol)  { $cols .= ", `$ordCol`";  $vals .= ", :ord";  }
        $cols .= ", created_at, updated_at";
        $vals .= ", :c, :u";

        $insDoc = $pdo->prepare("INSERT INTO asset_docs($cols) VALUES ($vals)");
        $ord = $startOrd;

        foreach ($docs as $d) {
          $path = substr((string)$d['path'],0,512);
          if ($path==='') continue;
          $label = (string)($d['label'] ?? '');
          if ($label==='') $label = filename_from_path($path);

          $p = [
            ':aid'=>$aid, ':path'=>$path, ':label'=>$label, ':mime'=>(string)($d['mime'] ?? ''),
            ':c'=>$now, ':u'=>$now
          ];
          if ($sizeCol) $p[':size'] = is_numeric($d['size'] ?? null) ? (int)$d['size'] : null;
          if ($ordCol)  $p[':ord']  = $ord++;

          $insDoc->execute($p);
        }
      };

      if (!empty($docsReplace)) {
        $pdo->prepare("DELETE FROM asset_docs WHERE asset_id=:id")->execute([":id"=>$aid]);
        $insertDocs($docsReplace, 0);
      }
      if (!empty($appendDocs)) {
        $insertDocs($appendDocs, 9999);
      }
    }
    // -------------- END DOCS --------------

    // return saved record
    $st = $pdo->prepare("SELECT * FROM assets WHERE id=:id LIMIT 1");
    $st->execute([":id" => $a["id"]]);
    $row = $st->fetch(PDO::FETCH_ASSOC);

    $links = [];
    if ((bool)$pdo->query("SHOW TABLES LIKE 'customer_assets_link'")->fetch()) {
      $lk = $pdo->prepare("SELECT customer_id FROM customer_assets_link WHERE asset_id=:id");
      $lk->execute([":id" => $a["id"]]);
      $links = array_map(fn($x)=>$x["customer_id"], $lk->fetchAll(PDO::FETCH_ASSOC));
    }

    $docs = [];
    if ((bool)$pdo->query("SHOW TABLES LIKE 'asset_docs'")->fetch()) {
      [$sizeCol, $ordCol] = get_doc_cols($pdo);
      $selCols = "path, label, mime";
      if ($sizeCol) $selCols .= ", `$sizeCol` AS size";
      $ordClause = $ordCol ? "`$ordCol`" : "id";
      $dq = $pdo->prepare("SELECT $selCols FROM asset_docs WHERE asset_id=:id ORDER BY $ordClause, id");
      $dq->execute([":id" => $a["id"]]);
      $docs = $dq->fetchAll(PDO::FETCH_ASSOC) ?: [];
    }

    $pdo->commit();
    echo json_encode(asset_row_to_payload($row, $links, $docs), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;

  } catch (Throwable $e) {
    if ($pdo->inTransaction()) { try { $pdo->rollBack(); } catch (Throwable $__) {} }
    http_response_code(500);
    echo json_encode(["error" => "Save failed", "detail" => $e->getMessage()]);
    exit;
  }
}

// =======================================================
// ======================= DELETE ========================
// =======================================================
if ($method === 'DELETE') {
  $id = substr(trim((string)($_GET['id'] ?? '')),0,32);
  $docPath = first_non_empty([$_GET['docPath'] ?? null, $_GET['path'] ?? null, $_GET['url'] ?? null]);
  $docPath = trim((string)($docPath ?? ''));

  if ($id==='' || $docPath==='') {
    http_response_code(400);
    echo json_encode(['error'=>'Missing id or docPath']);
    exit;
  }

  try {
    if (!table_exists($pdo,'asset_docs')) {
      echo json_encode(['ok'=>true,'note'=>'no docs table']);
      exit;
    }
    $st = $pdo->prepare("DELETE FROM asset_docs WHERE asset_id=:id AND path=:path");
    $st->execute([':id'=>$id, ':path'=>$docPath]);
    echo json_encode(['ok'=>true,'id'=>$id,'docPath'=>$docPath]);
    exit;
  } catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error'=>'Doc delete failed','detail'=>$e->getMessage()]);
    exit;
  }
}

// =======================================================
// ======================= VERSION =======================
// =======================================================
if (isset($_GET['version'])) {
  $row = $pdo->query("SELECT COUNT(*) c, COALESCE(MAX(updated_at),'1970-01-01 00:00:00') m FROM assets")->fetch();
  $etag = sha1(($row['c'] ?? '0').'|'.($row['m'] ?? '1970-01-01 00:00:00'));
  echo json_encode([
    'etag'=>$etag,
    'mtime'=>iso8601_utc($row['m'] ?? null),
    'store'=>'mysql:assets'
  ]);
  exit;
}

// =======================================================
// ======================= LIST GET ======================
// =======================================================
$q = isset($_GET['q']) ? trim((string)$_GET['q']) : '';
$params = [];
$where = '';
if ($q !== '') {
  $where = "WHERE CONCAT_WS(' ', id, name, plate, vin, make, model, color, year) LIKE :q";
  $params[':q'] = "%$q%";
}

$cols = [
  'id','name','plate','vin','odometer','year','make','model','trim','body','engine',
  'drivetrain','transmission','color','notes','created_at','updated_at'
];
if (column_exists($pdo,'assets','plate_state')) $cols[] = 'plate_state';
if (column_exists($pdo,'assets','unit_no'))     $cols[] = 'unit_no';
if (column_exists($pdo,'assets','fuel'))        $cols[] = 'fuel';
if (column_exists($pdo,'assets','image_url'))   $cols[] = 'image_url';

$sql = "SELECT ".implode(',',$cols)." FROM assets $where ORDER BY id";
$st = $pdo->prepare($sql);
$st->execute($params);
$rows = $st->fetchAll(PDO::FETCH_ASSOC);

$ids = array_map(fn($r)=>$r['id'],$rows);

$hasLinks = table_exists($pdo,'customer_assets_link');
$hasDocs  = table_exists($pdo,'asset_docs');

$linkMap = [];
$docsMap = [];

if ($ids) {
  if ($hasLinks) {
    $inQ = implode(',', array_fill(0,count($ids),'?'));
    $lk = $pdo->prepare("SELECT customer_id, asset_id FROM customer_assets_link WHERE asset_id IN ($inQ)");
    $lk->execute($ids);
    foreach ($lk->fetchAll(PDO::FETCH_ASSOC) as $r) {
      $aid = $r['asset_id'];
      if (!isset($linkMap[$aid])) $linkMap[$aid]=[];
      if (!in_array($r['customer_id'],$linkMap[$aid],true)) $linkMap[$aid][]=$r['customer_id'];
    }
  }

  if ($hasDocs) {
    [$sizeCol,$ordCol] = get_doc_cols($pdo);
    $selCols = "asset_id,path,label,mime,updated_at,id";
    if ($sizeCol) $selCols.=",`$sizeCol` AS size_bytes";
    if ($ordCol)  $selCols.=",`$ordCol` AS sort_order";

    $inQ = implode(',', array_fill(0,count($ids),'?'));
    $dk = $pdo->prepare("SELECT $selCols FROM asset_docs WHERE asset_id IN ($inQ) ORDER BY asset_id, sort_order, id");
    $dk->execute($ids);

    foreach ($dk->fetchAll(PDO::FETCH_ASSOC) as $d) {
      $aid = $d['asset_id'];
      if (!isset($docsMap[$aid])) $docsMap[$aid]=[];
      $path = (string)($d['path'] ?? '');
      $label = (string)($d['label'] ?? '');
      if ($label==='' && $path!=='') $label = filename_from_path($path);

      $docsMap[$aid][] = array_filter([
        'path'=>$path,
        'label'=>$label,
        'mime'=>(string)($d['mime'] ?? ''),
        'size'=>isset($d['size_bytes']) ? (int)$d['size_bytes'] : null,
        'updatedAt'=>(string)($d['updated_at'] ?? ''),
      ], fn($v)=>$v!=='' && $v!==null);
    }
  }
}

$out = [];
foreach ($rows as $a) {
  $out[] = [
    'id'=>$a['id'],
    'assetId'=>$a['id'],
    'name'=>$a['name'] ?? '',
    'assetName'=>$a['name'] ?? '',
    'plate'=>$a['plate'] ?? '',
    'plateState'=>$a['plate_state'] ?? '',
    'vin'=>$a['vin'] ?? '',
    'odometer'=>isset($a['odometer']) ? (int)$a['odometer'] : 0,
    'unitNo'=>$a['unit_no'] ?? '',
    'year'=>$a['year'] !== null ? (int)$a['year'] : null,
    'make'=>$a['make'] ?? '',
    'model'=>$a['model'] ?? '',
    'trim'=>$a['trim'] ?? '',
    'body'=>$a['body'] ?? '',
    'engine'=>$a['engine'] ?? '',
    'drivetrain'=>$a['drivetrain'] ?? '',
    'transmission'=>$a['transmission'] ?? '',
    'color'=>$a['color'] ?? '',
    'fuel'=>$a['fuel'] ?? '',
    'imageUrl'=>$a['image_url'] ?? null,
    'notes'=>$a['notes'] ?? '',
    'docs'=>$docsMap[$a['id']] ?? [],
    'linkedCustomerIds'=>$linkMap[$a['id']] ?? [],
    'owners'=>$linkMap[$a['id']] ?? [],
    'created'=>iso8601_utc($a['created_at'] ?? null),
    'updated'=>iso8601_utc($a['updated_at'] ?? null),
  ];
}

echo json_encode($out, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE);
