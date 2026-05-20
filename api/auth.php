<?php
// /api/auth.php — Email OR Username login, PHP sessions,
// + temp-password first-login flow (must_change_password + temp_password_expires_at).
// Last Revised: 2025-11-21
declare(strict_types=1);

/*
  Endpoints:
    POST /api/auth.php?action=login     {identifier, password}
    GET  /api/auth.php?action=session   -> { user, csrf }  | 401
    POST /api/auth.php?action=logout    -> { ok: true }

  users table expected cols:
    id, username, email, password_hash, name, role, is_active, created_at, updated_at
    must_change_password (TINYINT),
    temp_password_expires_at (DATETIME NULL)
*/

$is_https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ((string)($_SERVER['SERVER_PORT'] ?? '') === '443');

session_name('rel_session'); // ✅ predictable cookie name for .htaccess check
session_set_cookie_params([
  'lifetime' => 0,
  'path'     => '/',          // ✅ required
  'domain'   => '',           // host-only
  'secure'   => $is_https,    // ✅ true on https
  'httponly' => true,
  'samesite' => 'Lax',        // ✅ Chrome-friendly for same-site fetches
]);
session_start();

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Vary: Cookie');

$action = $_GET['action'] ?? '';

/* -------- DB connect using your /api/config.db.php (returns array) -------- */
function db(): PDO {
  static $pdo = null;
  if ($pdo) return $pdo;

  $cfgPath = __DIR__ . '/config.db.php';
  if (!is_file($cfgPath)) {
    http_response_code(500);
    echo json_encode(['error' => 'Missing config.db.php']); exit;
  }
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
    http_response_code(500);
    echo json_encode(['error' => 'DB connect failed', 'detail' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
    exit;
  }
}

/* ------------------------- helpers ------------------------- */
function read_json(): array {
  $raw = file_get_contents('php://input') ?: '';
  $j = json_decode($raw, true);
  return is_array($j) ? $j : [];
}
/* ---- DB-backed session bridge so endpoints that read `sessions` table work ---- */
function db_session_token(): string { return session_id(); }
function db_session_expiry(): string { return gmdate('Y-m-d H:i:s', time() + 60*60*24*30); } // 30 days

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
      ':t'   => $token,
      ':u'   => $userId,
      ':exp' => db_session_expiry(),
    ]);
  } catch (Throwable $e) {
    // Swallow quietly if table isn't deployed yet — app still works with PHP sessions.
  }
}

function revoke_session_row(PDO $pdo, string $token): void {
  if ($token === '') return;
  try {
    $pdo->prepare("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE token = :t")
        ->execute([':t' => $token]);
  } catch (Throwable $e) {}
}

function out($data, int $code = 200): void {
  http_response_code($code);
  echo json_encode($data, JSON_UNESCAPED_SLASHES);
  exit;
}
function require_post(): void {
  if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') out(['error' => 'POST required'], 405);
}
/** Generate/return CSRF in the current session (no rotation on read). */
function csrf(): string {
  if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
  return $_SESSION['csrf'];
}

/* -------------- queries (case-insensitive by table collation) -------------- */
function find_user_by_identifier(PDO $pdo, string $identifier): ?array {
  $identifier = trim($identifier);
  if ($identifier === '') return null;

  $isEmail = strpos($identifier, '@') !== false;

  $sql = $isEmail
   ? "SELECT id, email, username, password_hash, name, role, is_active,
             must_change_password, temp_password_expires_at
        FROM users WHERE email = :v LIMIT 1"
   : "SELECT id, email, username, password_hash, name, role, is_active,
             must_change_password, temp_password_expires_at
        FROM users WHERE username = :v LIMIT 1";

  $st = $pdo->prepare($sql);
  $st->execute([':v' => $identifier]);
  $row = $st->fetch();
  return $row ?: null;
}

function load_user(PDO $pdo, int $id): ?array {
  $st = $pdo->prepare("
    SELECT id, email, username, name, role, is_active, must_change_password
      FROM users
     WHERE id = :id
     LIMIT 1
  ");
  $st->execute([':id' => $id]);
  $row = $st->fetch();
  return $row ?: null;
}

/* ------------------------------ routes ------------------------------ */
switch ($action) {

  case 'session': {
    // READ-ONLY: never rotate id or csrf here
    if (!empty($_SESSION['user_id'])) {
      $pdo = db();
      $u = load_user($pdo, (int)$_SESSION['user_id']);
      if (!$u || !(int)$u['is_active']) {
        $_SESSION = [];
        session_write_close();
        session_destroy();
        out(['error' => 'Unauthorized'], 401);
      }

      $mustChange = (int)($u['must_change_password'] ?? 0) === 1;

      $user = [
        'id'          => (int)$u['id'],
        'email'       => $u['email'],
        'username'    => $u['username'],
        'displayName' => $u['name'],
        'role'        => $u['role'],
        'mustChangePassword' => $mustChange
      ];

      try {
        $pdo->prepare("UPDATE users SET updated_at = UTC_TIMESTAMP() WHERE id = :id")
            ->execute([':id' => (int)$u['id']]);
      } catch (Throwable $e) {}

      $token = csrf();
      setcookie('rel_csrf', $token, [
        'expires'  => 0,
        'path'     => '/',
        'domain'   => '',
        'secure'   => $is_https,
        'httponly' => false,
        'samesite' => 'Lax',
      ]);

      upsert_session_row($pdo, (int)$u['id'], db_session_token());

      session_write_close();
      out(['user' => $user, 'csrf' => $token]);
    }
    session_write_close();
    out(['error' => 'Unauthorized'], 401);
  }

  case 'login': {
    require_post();
    $pdo = db();
    $in  = read_json();
    $identifier = (string)($in['identifier'] ?? '');
    $password   = (string)($in['password']   ?? '');

    if ($identifier === '' || $password === '') {
      out(['error' => 'Identifier and password are required'], 400);
    }

    $u = find_user_by_identifier($pdo, $identifier);

    // Timing-safe-ish: always run verify
    $fake = '$2y$10$ABCDEFGHIJKLMNOPQRSTUV1234567890abcdefghijklmnopqrstuv12';
    $hash = $u['password_hash'] ?? $fake;
    $ok   = password_verify($password, $hash);

    if (!$u || !$ok) out(['error' => 'Invalid credentials'], 401);
    if (!(int)$u['is_active']) out(['error' => 'Account disabled'], 403);

    $mustChange = (int)($u['must_change_password'] ?? 0) === 1;

    // NEW: if temp password expired, block login
    if ($mustChange && !empty($u['temp_password_expires_at'])) {
      $expTs = strtotime((string)$u['temp_password_expires_at']);
      if ($expTs !== false && $expTs < time()) {
        out(['error' => 'TEMP_PASSWORD_EXPIRED'], 401);
      }
    }

    session_regenerate_id(true);

    $csrf = bin2hex(random_bytes(32));
    $_SESSION['user_id'] = (int)$u['id'];
    $_SESSION['csrf']    = $csrf;

    // NEW: store flag in session so guards can see it later
    $_SESSION['must_change_password'] = $mustChange ? 1 : 0;

    try {
      $pdo->prepare("
        UPDATE users
           SET updated_at = UTC_TIMESTAMP(), last_login_at = UTC_TIMESTAMP()
         WHERE id = :id
      ")->execute([':id' => (int)$u['id']]);
    } catch (Throwable $e) {}

    $user = [
      'id'          => (int)$u['id'],
      'email'       => $u['email'],
      'username'    => $u['username'],
      'displayName' => $u['name'],
      'role'        => $u['role'],
    ];

    upsert_session_row($pdo, (int)$u['id'], db_session_token());

    setcookie('rel_csrf', $csrf, [
      'expires'  => 0,
      'path'     => '/',
      'domain'   => '',
      'secure'   => $is_https,
      'httponly' => false,
      'samesite' => 'Lax',
    ]);

    session_write_close();

    // NEW: return flag so login page can redirect
    out([
      'ok' => true,
      'user' => $user,
      'csrf' => $csrf,
      'must_change_password' => $mustChange
    ]);
  }

  case 'logout': {
    require_post();
    $_SESSION = [];

    setcookie(session_name(), '', [
      'expires'  => time() - 3600,
      'path'     => '/',
      'domain'   => '',
      'secure'   => $is_https,
      'httponly' => true,
      'samesite' => 'Lax',
    ]);

    try {
      $pdo = db();
      $tok = $_COOKIE[session_name()] ?? session_id() ?? '';
      revoke_session_row($pdo, $tok);
    } catch (Throwable $e) {}

    setcookie('rel_csrf', '', [
      'expires'  => time() - 3600,
      'path'     => '/',
      'domain'   => '',
      'secure'   => $is_https,
      'httponly' => false,
      'samesite' => 'Lax',
    ]);

    session_write_close();
    session_destroy();
    out(['ok' => true]);
  }

  default:
    out(['error' => 'Unknown action'], 400);
}
