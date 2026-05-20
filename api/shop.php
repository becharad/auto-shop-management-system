<?php
// /api/shop.php — public GET (safe defaults), owner-only POST
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

function now_utc(): string { return gmdate('Y-m-d H:i:s'); }

/* ---- DB connect ------------------------------------------------------- */
function pdo_connect(): PDO {
  $cfg = require __DIR__ . '/config.db.php';
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";
  return new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
}

/* ---- Owner check (POST only) ------------------------------------------ */
function require_owner_or_403(PDO $pdo): void {
  $t = $_COOKIE['rel_session'] ?? '';
  if ($t === '') { http_response_code(401); echo json_encode(['error'=>'unauthorized']); exit; }

  try {
    $sql = "SELECT u.role, u.is_active
              FROM sessions s
              JOIN users u ON u.id = s.user_id
             WHERE s.token = :t
               AND s.revoked_at IS NULL
               AND s.expires_at > UTC_TIMESTAMP()
             LIMIT 1";
    $st = $pdo->prepare($sql);
    $st->execute([':t'=>$t]);
    $u = $st->fetch();
    if (!$u) { http_response_code(401); echo json_encode(['error'=>'unauthorized']); exit; }
    if ((string)$u['role'] !== 'owner' || (int)$u['is_active'] !== 1) {
      http_response_code(403); echo json_encode(['error'=>'forbidden (owner only)']); exit;
    }
  } catch (Throwable $e) {
    http_response_code(401); echo json_encode(['error'=>'unauthorized']); exit;
  }
}

/* ---- Agreements helpers ---------------------------------------------- */
function ag_normalize_type(string $t): string {
  $t = strtolower(trim($t));
  if (in_array($t, ['repair','repair_agreement','repair-language','repair_language'], true)) return 'repair';
  if (in_array($t, ['terms','tandc','invoice_footer','invoices','estimates'], true)) return 'terms';
  return 'repair';
}
function ag_ensure_shop_row(PDO $pdo, int $shopId): void {
  $pdo->exec("INSERT IGNORE INTO shop (id, name, created_at, updated_at) VALUES ($shopId, '', UTC_TIMESTAMP(), UTC_TIMESTAMP())");
}
function ag_get(PDO $pdo, int $shopId, string $type): array {
  $type = ag_normalize_type($type);
  try {
    $stmt = $pdo->prepare("SELECT type, title, body, updated_at FROM shop_agreements WHERE shop_id=:sid AND type=:t LIMIT 1");
    $stmt->execute([':sid'=>$shopId, ':t'=>$type]);
    $row = $stmt->fetch();
    if ($row) {
      return [
        'type' => (string)$row['type'],
        'title'=> $row['title'] ?? null,
        'body' => $row['body'] ?? '',
        'updated_at' => $row['updated_at'] ?? null,
      ];
    }
  } catch (Throwable $e) {}
  // Fallback: legacy invoice_footer (if column still exists)
  if ($type === 'terms') {
    try {
      $r = $pdo->query("SELECT invoice_footer FROM shop WHERE id={$shopId} LIMIT 1")->fetch();
      $body = (string)($r['invoice_footer'] ?? '');
      if (trim($body) !== '') {
        return ['type'=>'terms','title'=>'Terms & Conditions for Estimates & Invoices','body'=>$body,'updated_at'=>null];
      }
    } catch (Throwable $e) {}
  }
  return ['type'=>$type, 'title'=>null, 'body'=>'', 'updated_at'=>null];
}
function ag_save(PDO $pdo, int $shopId, string $type, ?string $title, string $body): array {
  $type  = ag_normalize_type($type);
  $title = $title !== null ? trim($title) : null;
  $now   = (new DateTime('now', new DateTimeZone('UTC')))->format('Y-m-d H:i:s');
  ag_ensure_shop_row($pdo, $shopId);
  $stmt = $pdo->prepare("
    INSERT INTO shop_agreements (shop_id, type, title, body, created_at, updated_at)
    VALUES (:sid, :t, :title, :body, :c, :u)
    ON DUPLICATE KEY UPDATE title=VALUES(title), body=VALUES(body), updated_at=VALUES(updated_at)
  ");
  $stmt->execute([':sid'=>$shopId, ':t'=>$type, ':title'=>$title, ':body'=>$body, ':c'=>$now, ':u'=>$now]);
  return ag_get($pdo, $shopId, $type);
}

/* ---- Shapes ----------------------------------------------------------- */
function default_hours(): array {
  $out = [];
  foreach (['Mon','Tue','Wed','Thu','Fri','Sat','Sun'] as $d) $out[$d] = ['open'=>null,'close'=>null];
  return $out;
}
function to_payload(array $shop, array $hours): array {
  return [
    'name'               => $shop['name'] ?? '',
    'legalName'          => $shop['legal_name'] ?? '',
    'phone'              => $shop['phone'] ?? '',
    'email'              => $shop['email'] ?? '',
    'website'            => $shop['website'] ?? '',
    'taxId'              => (string)($shop['tax_id'] ?? ''),
    'registrationNumber' => (string)($shop['registration_number'] ?? ''),
    'addr1'              => $shop['addr1'] ?? '',
    'addr2'              => $shop['addr2'] ?? '',
    'city'               => $shop['city'] ?? '',
    'state'              => $shop['state'] ?? '',
    'zip'                => $shop['zip'] ?? '',
    'country'            => $shop['country'] ?? '',
    'tz'                 => $shop['tz'] ?? 'America/New_York',
    'taxRate'            => isset($shop['tax_rate']) ? (float)$shop['tax_rate'] : 0.0,
    'laborRate'          => isset($shop['labor_rate']) ? (float)$shop['labor_rate'] : 0.0,
    'payments'           => [
      'payCard' => (int)($shop['pay_card'] ?? 0) === 1,
      'payCash' => (int)($shop['pay_cash'] ?? 0) === 1,
      'payACH'  => (int)($shop['pay_ach']  ?? 0) === 1,
      'payFin'  => (int)($shop['pay_fin']  ?? 0) === 1,
    ],
    'hours'              => $hours ?: default_hours(),
    'invoiceFooter'      => (string)($shop['invoice_footer'] ?? ''), // kept for print compatibility
  ];
}

/* ---- Read helpers (never throw for GET) ------------------------------- */
function safe_read_shop(PDO $pdo): array {
  $shop = [];
  $hours = default_hours();

  try {
    $shop = $pdo->query("SELECT * FROM shop WHERE id=1")->fetch() ?: [];
  } catch (Throwable $e) {}

  try {
    $rows = $pdo->query("SELECT dow, open_time, close_time FROM shop_hours ORDER BY sort_order")->fetchAll();
    if ($rows) {
      $h = [];
      foreach ($rows as $r) {
        $h[$r['dow']] = [
          'open'  => $r['open_time']  !== null ? substr($r['open_time'],  0, 5) : null,
          'close' => $r['close_time'] !== null ? substr($r['close_time'], 0, 5) : null,
        ];
      }
      $hours = array_merge(default_hours(), $h);
    }
  } catch (Throwable $e) {}

  // Overlay invoice_footer from shop_agreements('terms') if present (print compatibility)
  try {
    $r = $pdo->query("SELECT body FROM shop_agreements WHERE shop_id=1 AND type='terms' LIMIT 1")->fetch();
    if ($r && trim((string)$r['body']) !== '') $shop['invoice_footer'] = (string)$r['body'];
  } catch (Throwable $e) {}

  return [$shop, $hours];
}

/* ---- Router ----------------------------------------------------------- */
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET'; // define BEFORE using it

if ($method === 'GET') {
  try { $pdo = pdo_connect(); }
  catch (Throwable $e) { echo json_encode(to_payload([], default_hours())); exit; }

  $action = $_GET['action'] ?? '';

  if ($action === 'get_agreement') {
    $type = $_GET['type'] ?? 'repair';
    echo json_encode(ag_get($pdo, 1, $type), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
  }

  if ($action === 'list_agreements') {
    $a = ag_get($pdo, 1, 'repair');
    $b = ag_get($pdo, 1, 'terms');
    echo json_encode(['items'=>[$a, $b]], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
  }

  [$shop, $hours] = safe_read_shop($pdo);
  echo json_encode(to_payload($shop, $hours), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  exit;
}

if ($method === 'POST') {
  try { $pdo = pdo_connect(); }
  catch (Throwable $e) { http_response_code(500); echo json_encode(['error'=>'db','detail'=>$e->getMessage()]); exit; }

  require_owner_or_403($pdo);

  $raw = file_get_contents('php://input') ?: '';
  $in  = $raw !== '' ? json_decode($raw, true) : null;
  if (!is_array($in)) $in = []; // allow empty body if action comes via query

  // Accept action from either querystring OR JSON body
  $action = $_GET['action'] ?? ($in['action'] ?? '');

  // --- Agreement save (works with /api/shop.php?action=save_agreement) ---
  if ($action === 'save_agreement') {
    $type  = (string)($in['type'] ?? ($_POST['type'] ?? 'repair'));
    $title = isset($in['title']) ? (string)$in['title'] : null;
    $body  = (string)($in['body'] ?? ($_POST['body'] ?? ''));
    try {
      $saved = ag_save($pdo, 1, $type, $title, $body);
      echo json_encode(['ok'=>true, 'agreement'=>$saved], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
    } catch (Throwable $e) {
      http_response_code(500); echo json_encode(['error'=>'save_agreement failed','detail'=>$e->getMessage()]); exit;
    }
  }

  $now = now_utc();

  // Ensure base row
  try {
    $pdo->exec("INSERT IGNORE INTO shop (id, name, created_at, updated_at) VALUES (1, '', UTC_TIMESTAMP(), UTC_TIMESTAMP())");
  } catch (Throwable $e) {
    http_response_code(500); echo json_encode(['error'=>'shop table not ready','detail'=>$e->getMessage()]); exit;
  }

  // Scalars (keep both tax_id and registration_number; do NOT write invoice_footer here)
  $map = [
    'name'=>'name','legalName'=>'legal_name','phone'=>'phone','email'=>'email','website'=>'website',
    'taxId'=>'tax_id','registrationNumber'=>'registration_number',
    'addr1'=>'addr1','addr2'=>'addr2','city'=>'city','state'=>'state','zip'=>'zip',
    'country'=>'country','tz'=>'tz'
  ];
  $set = []; $p = [];
  foreach ($map as $ink => $col) {
    if (array_key_exists($ink, $in)) { $set[] = "$col=:$col"; $p[":$col"] = (string)$in[$ink]; }
  }
  if (array_key_exists('taxRate',   $in)) { $set[]='tax_rate=:tax_rate';     $p[':tax_rate']   = (float)$in['taxRate']; }
  if (array_key_exists('laborRate', $in)) { $set[]='labor_rate=:labor_rate'; $p[':labor_rate'] = (float)$in['laborRate']; }

  if (isset($in['payments']) && is_array($in['payments'])) {
    $pay = $in['payments'];
    $set[] = 'pay_card=:pay_card'; $p[':pay_card'] = !empty($pay['payCard']) ? 1 : 0;
    $set[] = 'pay_cash=:pay_cash'; $p[':pay_cash'] = !empty($pay['payCash']) ? 1 : 0;
    $set[] = 'pay_ach=:pay_ach';   $p[':pay_ach']  = !empty($pay['payACH'])  ? 1 : 0;
    $set[] = 'pay_fin=:pay_fin';   $p[':pay_fin']  = !empty($pay['payFin'])  ? 1 : 0;
  }

  if ($set) {
    $sql = "UPDATE shop SET ".implode(', ', $set).", updated_at=:u WHERE id=1";
    $p[':u'] = $now;
    try { $pdo->prepare($sql)->execute($p); }
    catch (Throwable $e) { http_response_code(500); echo json_encode(['error'=>'update shop failed','detail'=>$e->getMessage()]); exit; }
  }

  // Hours
  if (isset($in['hours']) && is_array($in['hours'])) {
    try {
      $exists = $pdo->query("SELECT COUNT(*) AS c FROM shop_hours")->fetch();
      if ((int)($exists['c'] ?? 0) === 0) {
        $order = ['Mon'=>1,'Tue'=>2,'Wed'=>3,'Thu'=>4,'Fri'=>5,'Sat'=>6,'Sun'=>7];
        $ins = $pdo->prepare("INSERT IGNORE INTO shop_hours (shop_id, dow, open_time, close_time, sort_order, created_at, updated_at)
                              VALUES (1, :d, NULL, NULL, :o, UTC_TIMESTAMP(), UTC_TIMESTAMP())");
        foreach ($order as $dow=>$ord) $ins->execute([':d'=>$dow, ':o'=>$ord]);
      }
    } catch (Throwable $e) {
      http_response_code(500); echo json_encode(['error'=>'shop_hours table not ready','detail'=>$e->getMessage()]); exit;
    }

    try {
      $up = $pdo->prepare("UPDATE shop_hours SET open_time=:o, close_time=:c, updated_at=:u WHERE shop_id=1 AND dow=:d");
      foreach (['Mon','Tue','Wed','Thu','Fri','Sat','Sun'] as $d) {
        if (!array_key_exists($d, $in['hours'])) continue;
        $h = (array)$in['hours'][$d];
        $open  = isset($h['open'])  && $h['open']  !== '' ? $h['open']  : null;
        $close = isset($h['close']) && $h['close'] !== '' ? $h['close'] : null;
        $up->execute([':o'=>$open, ':c'=>$close, ':u'=>$now, ':d'=>$d]);
      }
    } catch (Throwable $e) {
      http_response_code(500); echo json_encode(['error'=>'update hours failed','detail'=>$e->getMessage()]); exit;
    }
  }

  // Return fresh record (invoiceFooter overlaid from agreements)
  [$shop, $hours] = safe_read_shop($pdo);
  echo json_encode(to_payload($shop, $hours), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
  exit;
}

/* ---- Fallback --------------------------------------------------------- */
http_response_code(405);
echo json_encode(['error'=>'method not allowed']);
