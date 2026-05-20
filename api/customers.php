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
[$user, $csrf] = require_auth(db()); // roles optional; CSRF should be enforced only for POST/PUT/PATCH/DELETE

$pdo = db();

if (isset($_GET['version'])) {
  $row = $pdo->query("SELECT COUNT(*) c, COALESCE(MAX(updated_at),'1970-01-01 00:00:00') m FROM customers")->fetch();
  $etag  = sha1(($row['c'] ?? '0') . '|' . ($row['m'] ?? '1970-01-01 00:00:00'));
  $mtime = iso8601_utc($row['m'] ?? '1970-01-01 00:00:00');
  echo json_encode(['etag'=>$etag,'mtime'=>$mtime,'store'=>'mysql:customers'], JSON_UNESCAPED_SLASHES);
  exit;
}

$q = isset($_GET['q']) ? trim((string)$_GET['q']) : '';
$params = [];
$where = '';
if ($q !== '') {
  $where = "WHERE CONCAT_WS(' ', id, name, first_name, last_name, email, phone, mobile, street, city, state, zip) LIKE :q";
  $params[':q'] = '%'.$q.'%';
}

$sql = "SELECT id, first_name, last_name, name, email, phone, mobile, street, city, state, zip,
               started, created_at, updated_at
        FROM customers
        $where
        ORDER BY id";
$stmt = $pdo->prepare($sql);
$stmt->execute($params);
$rows = $stmt->fetchAll();

$ids = array_map(fn($r)=>$r['id'],$rows);
$linkMap = [];
if ($ids) {
  $in = implode(',', array_fill(0, count($ids), '?'));
  $stl = $pdo->prepare("SELECT customer_id, asset_id FROM customer_assets_link WHERE customer_id IN ($in)");
  $stl->execute($ids);
  foreach ($stl->fetchAll() as $lk) { $linkMap[$lk['customer_id']][] = $lk['asset_id']; }
}

$out = [];
foreach ($rows as $r) {
  $out[] = [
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
    'linkedAssetIds' => $linkMap[$r['id']] ?? [],
    'started'  => $r['started'],
    'created'  => iso8601_utc($r['created_at']),
    'updated'  => iso8601_utc($r['updated_at']),
  ];
}
echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
