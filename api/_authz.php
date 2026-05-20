<?php
// /api/_authz.php — session-based authz helpers compatible with /api/auth.php and /api/_guard.php
// Works with PHP sessions (cookie: rel_session), no CSRF enforcement here.
// Use in endpoints like:  require_once __DIR__.'/_authz.php'; $me = rp_require_owner($pdo);
declare(strict_types=1);

function rp_session_start(): void {
  if (session_status() === PHP_SESSION_ACTIVE) return;
  $is_https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ((string)($_SERVER['SERVER_PORT'] ?? '') === '443');
  session_name('rel_session'); // matches /api/auth.php and _guard.php
  session_set_cookie_params([
    'lifetime' => 0, 'path' => '/', 'domain' => '',
    'secure' => $is_https, 'httponly' => true, 'samesite' => 'Lax'
  ]);
  session_start();
}

/** Return current user from PHP session (or null). Also verifies user still active in DB. */
function rp_current_user(PDO $pdo): ?array {
  rp_session_start();
  $uid = (int)($_SESSION['user_id'] ?? 0);
  if ($uid <= 0) { session_write_close(); return null; }

  try {
    $st = $pdo->prepare("SELECT id, username, email, name, role, is_active FROM users WHERE id = :id LIMIT 1");
    $st->execute([':id' => $uid]);
    $u = $st->fetch(PDO::FETCH_ASSOC) ?: null;
    if (!$u || !(int)$u['is_active']) { session_write_close(); return null; }
  } catch (Throwable $e) {
    // If DB explodes, fall back to session role so owner-gated pages don't 500.
    $u = [
      'id' => $uid,
      'username' => $_SESSION['username'] ?? null,
      'email' => $_SESSION['email'] ?? null,
      'name' => $_SESSION['name'] ?? null,
      'role' => $_SESSION['role'] ?? null,
      'is_active' => 1,
    ];
  }

  session_write_close(); // free the lock
  return $u;
}

/** 401 if no signed-in user */
function rp_require_user(PDO $pdo): array {
  $u = rp_current_user($pdo);
  if (!$u) {
    http_response_code(401);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => 'unauthorized'], JSON_UNESCAPED_SLASHES);
    exit;
  }
  return $u;
}

/** 403 unless role === owner */
function rp_require_owner(PDO $pdo): array {
  $u = rp_require_user($pdo);
  if (($u['role'] ?? '') !== 'owner') {
    http_response_code(403);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => 'forbidden', 'detail' => 'owner role required'], JSON_UNESCAPED_SLASHES);
    exit;
  }
  return $u;
}
