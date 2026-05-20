<?php
// /reliapro/api/shop-logo.php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Access-Control-Allow-Origin: *');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

require __DIR__ . '/db.php';
$pdo = db();
$now = now_utc();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'POST') {
  // Clear
  if (!empty($_POST['delete'])) {
    $pdo->prepare("UPDATE shop SET logo_path=NULL, updated_at=:u WHERE id=1")->execute([':u'=>$now]);
    echo json_encode(['ok'=>true,'path'=>null]); exit;
  }

  // Expect multipart/form-data file "logo"
  if (!isset($_FILES['logo']) || $_FILES['logo']['error'] !== UPLOAD_ERR_OK) {
    http_response_code(400); echo json_encode(['error'=>'No file']); exit;
  }

  $tmp = $_FILES['logo']['tmp_name'];
  $name = basename((string)$_FILES['logo']['name']);
  $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
  if ($ext === '') $ext = 'png';

  $destDir = dirname(__DIR__).'/data/uploads/shop';
  if (!is_dir($destDir)) @mkdir($destDir, 0775, true);
  $destRel = '/data/uploads/shop/logo.' . $ext;
  $destAbs = dirname(__DIR__).$destRel;

  if (!@move_uploaded_file($tmp, $destAbs)) {
    // fallback copy
    if (!@copy($tmp, $destAbs)) {
      http_response_code(500); echo json_encode(['error'=>'Save failed']); exit;
    }
  }

  // Save relative path in DB
  $pdo->prepare("UPDATE shop SET logo_path=:p, updated_at=:u WHERE id=1")->execute([':p'=>$destRel, ':u'=>$now]);
  echo json_encode(['ok'=>true,'path'=>$destRel]); exit;
}

if ($method === 'GET') {
  $row = $pdo->query("SELECT logo_path FROM shop WHERE id=1")->fetch();
  echo json_encode(['path'=>$row['logo_path'] ?? null], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE); exit;
}

http_response_code(405);
echo json_encode(['error'=>'Method not allowed']);
