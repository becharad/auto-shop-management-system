<?php
// /api/_guard.php — unified session + optional role + CSRF (only for unsafe methods)
// Last Revised: 2025-11-09
declare(strict_types=1);

require_once __DIR__ . '/db.php'; // ensure db() exists

/**
 * require_auth(PDO $pdo = null, array $roles = null): array{array $user, ?string $csrf}
 * - Checks PHP session (cookie name = rel_session)
 * - If $roles provided (e.g. ['owner','manager']), verifies user's role (from DB if available)
 * - Enforces CSRF ONLY for methods other than GET/HEAD/OPTIONS
 * - Returns [$user, $csrf]
 * - Releases the session lock immediately (session_write_close) to avoid request stalls
 */
function require_auth(PDO $pdo = null, array $roles = null): array
{
    // Start session with SAME cookie name as /api/auth.php
    $is_https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || ((string)($_SERVER['SERVER_PORT'] ?? '') === '443');
    if (session_status() !== PHP_SESSION_ACTIVE) {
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
    }

    $uid = (int)($_SESSION['user_id'] ?? 0);
    if ($uid <= 0) {
        session_write_close();
        http_response_code(401);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode(['error' => 'Unauthorized'], JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Optional: role check (if roles provided)
    if ($roles && $roles !== ['*']) {
        $role  = $_SESSION['role'] ?? null;
        $active = 1;
        if ($pdo instanceof PDO) {
            try {
                $st = $pdo->prepare("SELECT role, is_active FROM users WHERE id = :id LIMIT 1");
                $st->execute([':id' => $uid]);
                $row = $st->fetch(PDO::FETCH_ASSOC) ?: [];
                $role = $row['role'] ?? $role;
                $active = (int)($row['is_active'] ?? 1);
            } catch (Throwable $e) {
                // ignore DB errors here; fall back to session values
            }
        }
        if (!$active || ($role !== null && !in_array($role, $roles, true))) {
            session_write_close();
            http_response_code(403);
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(['error' => 'Forbidden'], JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    // CSRF for state-changing methods only
    $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if (!in_array($method, ['GET', 'HEAD', 'OPTIONS'], true)) {
        $provided = $_SERVER['HTTP_X_CSRF'] ?? ($_POST['csrf'] ?? ($_GET['csrf'] ?? null));
        $expected = $_SESSION['csrf'] ?? '';
        if (!$provided || !hash_equals((string)$expected, (string)$provided)) {
            session_write_close();
            http_response_code(401);
            header('Content-Type: application/json; charset=utf-8');
            echo json_encode(['error' => 'CSRF'], JSON_UNESCAPED_SLASHES);
            exit;
        }
    }

    $user = [
        'id'       => $uid,
        'username' => $_SESSION['username'] ?? null,
        'email'    => $_SESSION['email'] ?? null,
        'role'     => $_SESSION['role'] ?? null,
    ];
    $csrf = $_SESSION['csrf'] ?? null;

    // Release the lock so parallel API calls don’t block
    session_write_close();

    return [$user, $csrf];
}
