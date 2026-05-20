<?php
declare(strict_types=1);

// ---- Session bootstrap (match /api/auth.php) ----
$is_https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['SERVER_PORT'] ?? '') == '443');
session_set_cookie_params([
  'lifetime' => 0,
  'path'     => '/',
  'domain'   => '',
  'secure'   => $is_https,
  'httponly' => true,
  'samesite' => 'Lax',
]);
session_name('rel_session');
if (session_status() !== PHP_SESSION_ACTIVE) session_start();

// ---- Standard headers ----
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

// ---- Auth guard (GET does NOT need CSRF) ----
require __DIR__ . '/db.php';
require __DIR__ . '/_guard.php';
[$user, $csrf] = require_auth(db());

$pdo = db();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function clean_customer(array $c): array {
  return [
    'id'        => $c['id'] ?? null,
    'firstName' => trim((string)($c['firstName'] ?? '')),
    'lastName'  => trim((string)($c['lastName']  ?? '')),
    'name'      => trim((string)($c['name']      ?? '')),
    'email'     => trim((string)($c['email']     ?? '')),
    'phone'     => trim((string)($c['phone']     ?? '')),
    'mobile'    => trim((string)($c['mobile']    ?? '')),
    'address'   => [
      'street' => trim((string)($c['address']['street'] ?? '')),
      'city'   => trim((string)($c['address']['city']   ?? '')),
      'state'  => trim((string)($c['address']['state']  ?? '')),
      'zip'    => trim((string)($c['address']['zip']    ?? '')),
    ],
    'linkedAssetIds' => array_values(array_filter(array_map('strval', $c['linkedAssetIds'] ?? []))),
    'started'  => ($c['started'] ?? '') !== '' ? substr((string)$c['started'], 0, 10) : null,
  ];
}

function row_to_payload(array $r, array $links): array {
  return [
    'id'        => $r['id'],
    'firstName' => $r['first_name'],
    'lastName'  => $r['last_name'],
    'name'      => $r['name'],
    'email'     => $r['email'],
    'phone'     => $r['phone'],
    'mobile'    => $r['mobile'],
    'address'   => [
      'street' => $r['street'],
      'city'   => $r['city'],
      'state'  => $r['state'],
      'zip'    => $r['zip'],
    ],
    'linkedAssetIds' => $links,
    'started'  => $r['started'],
    'created'  => iso8601_utc($r['created_at']),
    'updated'  => iso8601_utc($r['updated_at']),
  ];
}

if ($method === 'GET') {
  $id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
  if ($id === '') { http_response_code(400); echo json_encode(['error'=>'Missing id']); exit; }

  $st = $pdo->prepare("SELECT * FROM customers WHERE id=:id LIMIT 1");
  $st->execute([':id'=>$id]);
  $r = $st->fetch();
  if (!$r) { http_response_code(404); echo json_encode(['error'=>'Not found']); exit; }

  $lk = $pdo->prepare("SELECT asset_id FROM customer_assets_link WHERE customer_id=:id");
  $lk->execute([':id'=>$id]);
  $links = array_map(fn($x)=>$x['asset_id'],$lk->fetchAll());

  echo json_encode(row_to_payload($r,$links), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
}

if ($method === 'POST') {
  $raw = file_get_contents('php://input') ?: '{}';
  $in  = json_decode($raw, true);
  if (!is_array($in)) { http_response_code(400); echo json_encode(['error'=>'Invalid JSON']); exit; }
  $c = clean_customer($in);
  $now = now_utc();

  $isCreate = empty($c['id']);
  if ($isCreate) {
    $c['id'] = next_customer_id($pdo);
    $sql = "INSERT INTO customers
              (id, first_name, last_name, name, email, phone, mobile, street, city, state, zip, started, created_at, updated_at)
            VALUES
              (:id, :first_name, :last_name, :name, :email, :phone, :mobile, :street, :city, :state, :zip, :started, :created_at, :updated_at)";

    $params = [
      ':id'          => $c['id'],
      ':first_name'  => $c['firstName'],
      ':last_name'   => $c['lastName'],
      ':name'        => $c['name'] !== '' ? $c['name'] : trim($c['firstName'].' '.$c['lastName']),
      ':email'       => $c['email'],
      ':phone'       => $c['phone'],
      ':mobile'      => $c['mobile'],
      ':street'      => $c['address']['street'],
      ':city'        => $c['address']['city'],
      ':state'       => $c['address']['state'],
      ':zip'         => $c['address']['zip'],
      ':started'     => $c['started'] ?: null,
      ':created_at'  => $now,          // INSERT only
      ':updated_at'  => $now,
    ];
  } else {
    $sql = "UPDATE customers SET
              first_name=:first_name, last_name=:last_name, name=:name,
              email=:email, phone=:phone, mobile=:mobile,
              street=:street, city=:city, state=:state, zip=:zip,
              started=:started, updated_at=:updated_at
            WHERE id=:id";

    $params = [
      ':id'          => $c['id'],
      ':first_name'  => $c['firstName'],
      ':last_name'   => $c['lastName'],
      ':name'        => $c['name'] !== '' ? $c['name'] : trim($c['firstName'].' '.$c['lastName']),
      ':email'       => $c['email'],
      ':phone'       => $c['phone'],
      ':mobile'      => $c['mobile'],
      ':street'      => $c['address']['street'],
      ':city'        => $c['address']['city'],
      ':state'       => $c['address']['state'],
      ':zip'         => $c['address']['zip'],
      ':started'     => $c['started'] ?: null,
      ':updated_at'  => $now,          // no :created_at on UPDATE
    ];
  }

  try {
    $st = $pdo->prepare($sql);
    $st->execute($params);
    
    // Replace asset links
    $pdo->prepare("DELETE FROM customer_assets_link WHERE customer_id=:id")->execute([':id'=>$c['id']]);
    if (!empty($c['linkedAssetIds'])) {
      $ins = $pdo->prepare("INSERT INTO customer_assets_link (customer_id, asset_id) VALUES (:cid, :aid)");
      foreach ($c['linkedAssetIds'] as $aid) { $ins->execute([':cid'=>$c['id'], ':aid'=>$aid]); }
    }

    // Return saved record
    $r = $pdo->prepare("SELECT * FROM customers WHERE id=:id LIMIT 1");
    $r->execute([':id'=>$c['id']]);
    $row = $r->fetch();

    $lk = $pdo->prepare("SELECT asset_id FROM customer_assets_link WHERE customer_id=:id");
    $lk->execute([':id'=>$c['id']]);
    $links = array_map(fn($x)=>$x['asset_id'],$lk->fetchAll());

    echo json_encode(row_to_payload($row,$links), JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
  } catch (Throwable $e) {
    http_response_code(500); echo json_encode(['error'=>'Write failed','detail'=>$e->getMessage()]); exit;
  }
}

if ($method === 'DELETE') {
  $id = isset($_GET['id']) ? trim((string)$_GET['id']) : '';
  if ($id === '') { http_response_code(400); echo json_encode(['error'=>'Missing id']); exit; }
  try {
    $pdo->prepare("DELETE FROM customer_assets_link WHERE customer_id=:id")->execute([':id'=>$id]);
    $st = $pdo->prepare("DELETE FROM customers WHERE id=:id");
    $st->execute([':id'=>$id]);
    echo json_encode(['ok'=>true,'id'=>$id]); exit;
  } catch (Throwable $e) {
    http_response_code(500); echo json_encode(['error'=>'Delete failed','detail'=>$e->getMessage()]); exit;
  }
}

http_response_code(405);
echo json_encode(['error'=>'Method not allowed']);
