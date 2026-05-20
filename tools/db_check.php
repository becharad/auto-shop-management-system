<?php
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

require __DIR__ . '/../api/db.php';

try {
  $pdo = db();
  $ver = $pdo->query('SELECT VERSION() v')->fetch()['v'] ?? 'unknown';
  echo json_encode(['ok' => true, 'mysql_version' => $ver], JSON_UNESCAPED_SLASHES);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['ok' => false, 'error' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
}
