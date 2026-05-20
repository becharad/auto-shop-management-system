<?php
// /api/set_password.php — allow signed-in user on temp password to set a real one.
// Last Revised: 2025-11-21
declare(strict_types=1);

$is_https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ((string)($_SERVER['SERVER_PORT'] ?? '') === '443');

session_name('rel_session');
session_set_cookie_params([
  'lifetime' => 0,
  'path'     => '/',
  'domain'   => '',
  'secure'   => $is_https,
  'httponly' => true,
  'samesite' => 'Lax',
]);
session_start();

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

function out($data, int $code = 200): void {
  http_response_code($code);
  echo json_encode($data, JSON_UNESCAPED_SLASHES);
  exit;
}
function require_post(): void {
  if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') out(['error' => 'POST required'], 405);
}
function read_json(): array {
  $raw = file_get_contents('php://input') ?: '';
  $j = json_decode($raw, true);
  return is_array($j) ? $j : [];
}

function db(): PDO {
  static $pdo = null;
  if ($pdo) return $pdo;

  $cfgPath = __DIR__ . '/config.db.php';
  if (!is_file($cfgPath)) out(['error' => 'Missing config.db.php'], 500);
  $cfg = require $cfgPath;

  $dsn = sprintf(
    'mysql:host=%s;dbname=%s;charset=%s',
    $cfg['host'] ?? 'localhost',
    $cfg['dbname'] ?? '',
    $cfg['charset'] ?? 'utf8mb4'
  );
  try {
    $pdo = new PDO($dsn, $cfg['user'] ?? '', $cfg['pass'] ?? '', [
      PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
      PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    return $pdo;
  } catch (Throwable $e) {
    out(['error' => 'DB connect failed', 'detail' => $e->getMessage()], 500);
  }
}

// mirror helper (same as auth.php)
function db_session_token(): string { return session_id(); }
function db_session_expiry(): string { return gmdate('Y-m-d H:i:s', time() + 60*60*24*30); }
function upsert_session_row(PDO $pdo, int $userId, string $token): void {
  try {
    $sql = "INSERT INTO sessions (token, user_id, created_at, last_seen, expires_at)
            VALUES (:t, :u, UTC_TIMESTAMP(), UTC_TIMESTAMP(), :exp)
            ON DUPLICATE KEY UPDATE
              user_id = VALUES(user_id),
              revoked_at = NULL,
              last_seen = UTC_TIMESTAMP(),
              expires_at = VALUES(expires_at)";
    $pdo->prepare($sql)->execute([
      ':t' => $token, ':u' => $userId, ':exp' => db_session_expiry()
    ]);
  } catch (Throwable $e) {}
}

/* ---------------- route ---------------- */
require_post();

$uid = (int)($_SESSION['user_id'] ?? 0);
if ($uid <= 0) out(['error' => 'unauthorized'], 401);

// CSRF check: header X-CSRF or body csrf must match session
$in = read_json();
$hdr = $_SERVER['HTTP_X_CSRF'] ?? '';
$csrf_in = (string)($hdr ?: ($in['csrf'] ?? ''));
$csrf_sess = (string)($_SESSION['csrf'] ?? '');
if ($csrf_sess === '' || !hash_equals($csrf_sess, $csrf_in)) {
  out(['error' => 'csrf_failed'], 403);
}

$new     = trim((string)($in['new_password'] ?? ''));
$confirm = trim((string)($in['confirm_password'] ?? ''));

if ($new === '' || $confirm === '' || $new !== $confirm) {
  out(['error' => 'PASSWORD_MISMATCH'], 400);
}

// strength (tune as desired)
if (strlen($new) < 10 ||
    !preg_match('/[A-Z]/', $new) ||
    !preg_match('/[a-z]/', $new) ||
    !preg_match('/[0-9]/', $new)) {
  out(['error' => 'WEAK_PASSWORD'], 400);
}

$hash = password_hash($new, PASSWORD_DEFAULT);

$pdo = db();
$st = $pdo->prepare("
  UPDATE users
     SET password_hash = :h,
         must_change_password = 0,
         temp_password_expires_at = NULL,
         password_set_at = UTC_TIMESTAMP(),
         updated_at = UTC_TIMESTAMP()
   WHERE id = :id
");
$st->execute([':h' => $hash, ':id' => $uid]);

// rotate session id again for safety + new csrf
session_regenerate_id(true);
$_SESSION['must_change_password'] = 0;
$_SESSION['csrf'] = bin2hex(random_bytes(32));
$csrf_new = $_SESSION['csrf'];

setcookie('rel_csrf', $csrf_new, [
  'expires'  => 0,
  'path'     => '/',
  'domain'   => '',
  'secure'   => $is_https,
  'httponly' => false,
  'samesite' => 'Lax'
]);

upsert_session_row($pdo, $uid, db_session_token());
session_write_close();

out(['ok' => true, 'csrf' => $csrf_new]);
