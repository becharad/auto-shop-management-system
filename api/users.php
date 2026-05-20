<?php
// /api/users.php
// Users CRUD compatible with migration 0007_auth + emails for invite/reset
// + temp-password first-login flow: must_change_password + temp_password_expires_at
// + optional system/hidden/unmanaged protections if columns exist
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');

function now_utc(): string {
  $dt = new DateTime('now', new DateTimeZone('UTC'));
  return $dt->format('Y-m-d H:i:s');
}

// ---- DB ----
try {
  $cfg = require __DIR__ . '/config.db.php';
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";
  $pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error' => 'DB connect failed', 'detail' => $e->getMessage()]);
  exit;
}

/* ===== OWNER-ONLY ENFORCEMENT ===== */
require_once __DIR__ . '/_authz.php';
$ME = rp_require_owner($pdo); // blocks non-owners via 401/403

// ---- Mail config (optional) ----
$mailCfg = null;
try { $mailCfg = require __DIR__ . '/config.mail.php'; } catch (Throwable $e) {}

$HAS_PHPMAILER = false;
if (!$HAS_PHPMAILER && file_exists(__DIR__ . '/../vendor/autoload.php')) {
  require_once __DIR__ . '/../vendor/autoload.php';
  $HAS_PHPMAILER = class_exists('PHPMailer\\PHPMailer\\PHPMailer');
}
if (!$HAS_PHPMAILER) {
  $phBase = __DIR__ . '/../lib/PHPMailer/src';
  if (file_exists("$phBase/PHPMailer.php") && file_exists("$phBase/SMTP.php") && file_exists("$phBase/Exception.php")) {
    require_once "$phBase/PHPMailer.php";
    require_once "$phBase/SMTP.php";
    require_once "$phBase/Exception.php";
    $HAS_PHPMAILER = class_exists('PHPMailer\\PHPMailer\\PHPMailer');
  }
}

use PHPMailer\PHPMailer\PHPMailer;

function send_credentials_email(?array $mailCfg, string $toEmail, string $toName, string $username, string $tempPassword, string $purpose): array {
  if (!$mailCfg || empty($mailCfg['enabled'])) return ['mailed'=>false, 'note'=>'mailer disabled or missing config'];

  $baseUrl  = rtrim((string)($mailCfg['baseUrl'] ?? ''), '/');
  $loginUrl = $baseUrl ? ($baseUrl . '/public/login.html') : '/public/login.html';
  $fromEmail = (string)($mailCfg['fromEmail'] ?? 'noreply@example.com');
  $fromName  = (string)($mailCfg['fromName']  ?? 'ReliaPro');

  $subject = $purpose === 'reset' ? 'Your ReliaPro password was reset' : 'Your ReliaPro account';
  $intro   = $purpose === 'reset' ? 'Your password has been reset.' : 'You have been invited to ReliaPro.';

  $html = <<<HTML
  <div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#111">
    <p>Hello {$toName},</p>
    <p>{$intro}</p>
    <p>
      <a href="{$loginUrl}" style="background:#2563eb;color:#fff;text-decoration:none;padding:8px 12px;border-radius:8px;display:inline-block">Open ReliaPro</a>
    </p>
    <p><strong>Username:</strong> {$username}<br>
       <strong>Temporary password:</strong> {$tempPassword}</p>
    <p>For security, please sign in and change your password right away.</p>
  </div>
HTML;

  $text = "Hello {$toName},\n\n{$intro}\n\nOpen: {$loginUrl}\n\nUsername: {$username}\nTemporary password: {$tempPassword}\n\nPlease sign in and change your password.";

  if (class_exists('PHPMailer\\PHPMailer\\PHPMailer')) {
    try {
      $m = new PHPMailer(true);
      $m->isSMTP();
      $m->Host       = (string)($mailCfg['host'] ?? '');
      $m->Port       = (int)($mailCfg['port'] ?? 465);
      $m->SMTPAuth   = true;
      $m->SMTPSecure = (string)($mailCfg['secure'] ?? 'ssl');
      $m->Username   = (string)($mailCfg['username'] ?? '');
      $m->Password   = (string)($mailCfg['password'] ?? '');
      $m->CharSet    = 'UTF-8';

      $m->setFrom($fromEmail, $fromName);
      $m->addAddress($toEmail, $toName ?: $toEmail);
      $m->Subject = $subject;
      $m->isHTML(true);
      $m->Body    = $html;
      $m->AltBody = $text;
      $m->send();
      return ['mailed'=>true];
    } catch (Throwable $e) {
      return ['mailed'=>false, 'error'=>'PHPMailer error: '.$e->getMessage()];
    }
  }

  // Fallback mail()
  $headers = [
    "MIME-Version: 1.0",
    "Content-type: text/html; charset=UTF-8",
    "From: {$fromName} <{$fromEmail}>"
  ];
  $ok = @mail($toEmail, $subject, $html, implode("\r\n", $headers));
  return ['mailed'=>$ok, 'note'=>'fallback mail() used'];
}

// ---- Roles (enum) ----
const ROLES = ['owner','manager','frontdesk','tech','viewer'];
function valid_role(string $r): bool { return in_array($r, ROLES, true); }
function conflict(string $msg){ http_response_code(409); echo json_encode(['error'=>$msg]); exit; }
function bad(string $msg){ http_response_code(400); echo json_encode(['error'=>$msg]); exit; }

/* ===== Optional-column helpers (no assumptions) ===== */
function has_col(PDO $pdo, string $col): bool {
  static $cache = [];
  if (array_key_exists($col, $cache)) return $cache[$col];
  try {
    $st = $pdo->prepare("
      SELECT 1
        FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'users'
         AND COLUMN_NAME = :c
       LIMIT 1
    ");
    $st->execute([':c'=>$col]);
    $cache[$col] = (bool)$st->fetchColumn();
  } catch (Throwable $e) {
    $cache[$col] = false;
  }
  return $cache[$col];
}

function guard_protected_user(array $u, string $what): void {
  if (isset($u['is_system']) && (int)$u['is_system'] === 1) {
    bad("cannot {$what} a system user");
  }
  if (isset($u['is_managed']) && (int)$u['is_managed'] === 0) {
    bad("cannot {$what} an unmanaged user");
  }
}

// ---- GET: list users ----
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  try {
    $q = $_GET['q'] ?? '';
    $whereHidden = has_col($pdo, 'is_hidden') ? " AND is_hidden=0 " : "";

    if ($q !== '') {
      $like = '%'.$q.'%';
      $st = $pdo->prepare("
        SELECT id, username, email, name, role, is_active, created_at, updated_at
          FROM users
         WHERE (username LIKE :s OR email LIKE :s OR name LIKE :s)
               {$whereHidden}
         ORDER BY name ASC, username ASC
      ");
      $st->execute([':s'=>$like]);
    } else {
      $st = $pdo->query("
        SELECT id, username, email, name, role, is_active, created_at, updated_at
          FROM users
         WHERE 1=1 {$whereHidden}
         ORDER BY name ASC, username ASC
      ");
    }
    echo json_encode($st->fetchAll(), JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE);
    exit;
  } catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error'=>'List failed','detail'=>$e->getMessage()]);
    exit;
  }
}

// ---- POST: actions ----
$raw = file_get_contents('php://input');
$body = json_decode($raw ?: '[]', true) ?: [];
$action = (string)($body['action'] ?? '');

try {
  if ($action === 'invite') {
    $username = trim((string)($body['username'] ?? ''));
    $name     = trim((string)($body['name'] ?? ''));
    $email    = trim((string)($body['email'] ?? ''));
    $role     = (string)($body['role'] ?? 'viewer');

    if ($username === '' || $name === '') bad('username and name are required');
    if (!valid_role($role)) bad('invalid role');

    // unique constraints
    $chk = $pdo->prepare("SELECT 1 FROM users WHERE username=:u OR (email IS NOT NULL AND email=:e)");
    $chk->execute([':u'=>$username, ':e'=>$email !== '' ? $email : '__none__']);
    if ($chk->fetch()) conflict('username or email already exists');

    // temp password + hash
    $temp = bin2hex(random_bytes(4));
    $algo = defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_DEFAULT;
    $hash = password_hash($temp, $algo);
    if ($hash === false) throw new RuntimeException('password_hash failed');

    $now = now_utc();

    // Build INSERT with optional cols if they exist
    $cols = ['username','email','password_hash','name','role','is_active','created_at','updated_at'];
    $vals = [':u',':e',':h',':n',':r','1',':c',':u2'];
    $params = [
      ':u'=>$username,
      ':e'=>$email !== '' ? $email : null,
      ':h'=>$hash,
      ':n'=>$name,
      ':r'=>$role,
      ':c'=>$now,
      ':u2'=>$now,
    ];

    // --- NEW: force must_change_password=1 for new users ---
    if (has_col($pdo, 'must_change_password')) {
      $cols[] = 'must_change_password';
      $vals[] = '1';
    }
    if (has_col($pdo, 'temp_password_expires_at')) {
      $cols[] = 'temp_password_expires_at';
      $vals[] = 'DATE_ADD(:c, INTERVAL 7 DAY)';
    }
    if (has_col($pdo, 'password_set_at')) {
      $cols[] = 'password_set_at';
      $vals[] = 'NULL';
    }

    $sql = "INSERT INTO users (".implode(',', $cols).") VALUES (".implode(',', $vals).")";
    $ins = $pdo->prepare($sql);
    $ins->execute($params);

    $id = (int)$pdo->lastInsertId();

    $mailRes = ['mailed'=>false, 'note'=>'no email provided'];
    if ($email !== '') {
      $mailRes = send_credentials_email($mailCfg, $email, $name, $username, $temp, 'invite');
    }

    echo json_encode([
      'ok'=>true,
      'id'=>$id,
      'mail'=>$mailRes,
      'temp_password'=>$temp,
      'must_change_password'=>true
    ]);
    exit;
  }

  if ($action === 'update') {
    $id       = (int)($body['id'] ?? 0);
    $name     = trim((string)($body['name'] ?? ''));
    $username = trim((string)($body['username'] ?? ''));
    $emailRaw = trim((string)($body['email'] ?? ''));
    $email    = ($emailRaw === '') ? null : $emailRaw;

    if ($id <= 0) bad('id required');
    if ($name === '' || $username === '') bad('name and username are required');

    // Optional protected-user guard
    $sel = "id";
    if (has_col($pdo,'is_system'))  $sel .= ", is_system";
    if (has_col($pdo,'is_managed')) $sel .= ", is_managed";
    $cur = $pdo->prepare("SELECT {$sel} FROM users WHERE id=:id");
    $cur->execute([':id'=>$id]);
    $u0 = $cur->fetch();
    if (!$u0) bad('user not found');
    guard_protected_user($u0, 'update');

    // Enforce uniqueness (username)
    $chk1 = $pdo->prepare("SELECT id FROM users WHERE username=:u AND id<>:id");
    $chk1->execute([':u'=>$username, ':id'=>$id]);
    if ($chk1->fetch()) conflict('username already exists');

    // Enforce uniqueness (email if provided)
    if ($email !== null) {
      $chk2 = $pdo->prepare("SELECT id FROM users WHERE email=:e AND id<>:id");
      $chk2->execute([':e'=>$email, ':id'=>$id]);
      if ($chk2->fetch()) conflict('email already exists');
    }

    $st = $pdo->prepare("UPDATE users SET name=:n, username=:u, email=:e, updated_at=:t WHERE id=:id");
    $st->execute([
      ':n'=>$name, ':u'=>$username, ':e'=>$email, ':t'=>now_utc(), ':id'=>$id
    ]);

    echo json_encode(['ok'=>true]); exit;
  }

  if ($action === 'set_role') {
    $id   = (int)($body['id'] ?? 0);
    $role = (string)($body['role'] ?? '');
    if ($id <= 0) bad('id required');
    if (!valid_role($role)) bad('invalid role');

    // Optional protected-user guard
    $sel = "role, is_active";
    if (has_col($pdo,'is_system'))  $sel .= ", is_system";
    if (has_col($pdo,'is_managed')) $sel .= ", is_managed";
    $cur = $pdo->prepare("SELECT {$sel} FROM users WHERE id=:id");
    $cur->execute([':id'=>$id]);
    $row = $cur->fetch();
    if (!$row) bad('user not found');
    guard_protected_user($row, 'change role for');

    // Prevent demoting last active owner
    if ($role !== 'owner') {
      if ($row['role']==='owner') {
        $c = (int)$pdo->query("SELECT COUNT(*) AS c FROM users WHERE role='owner' AND is_active=1")->fetch()['c'];
        if ($c <= 1) bad('cannot demote the last active owner');
      }
    }

    $st = $pdo->prepare("UPDATE users SET role=:r, updated_at=:u WHERE id=:id");
    $st->execute([':r'=>$role, ':u'=>now_utc(), ':id'=>$id]);
    echo json_encode(['ok'=>true]); exit;
  }

  if ($action === 'set_active') {
    $id = (int)($body['id'] ?? 0);
    $is_active = (int)($body['is_active'] ?? 0) ? 1 : 0;
    if ($id <= 0) bad('id required');

    // Optional protected-user guard
    $sel = "role, is_active";
    if (has_col($pdo,'is_system'))  $sel .= ", is_system";
    if (has_col($pdo,'is_managed')) $sel .= ", is_managed";
    $row = $pdo->prepare("SELECT {$sel} FROM users WHERE id=:id");
    $row->execute([':id'=>$id]);
    $who = $row->fetch();
    if (!$who) bad('user not found');
    guard_protected_user($who, 'activate/deactivate');

    // Prevent deactivating last active owner
    if ($is_active === 0) {
      if ($who['role']==='owner') {
        $c = (int)$pdo->query("SELECT COUNT(*) AS c FROM users WHERE role='owner' AND is_active=1")->fetch()['c'];
        if ($c <= 1) bad('cannot deactivate the last active owner');
      }
    }

    $st = $pdo->prepare("UPDATE users SET is_active=:a, updated_at=:u WHERE id=:id");
    $st->execute([':a'=>$is_active, ':u'=>now_utc(), ':id'=>$id]);
    echo json_encode(['ok'=>true]); exit;
  }

  if ($action === 'reset_password') {
    $id = (int)($body['id'] ?? 0);
    if ($id <= 0) bad('id required');

    // Pull optional protection flags only if they exist
    $sel = "username, email, name";
    if (has_col($pdo,'is_system'))  $sel .= ", is_system";
    if (has_col($pdo,'is_managed')) $sel .= ", is_managed";

    $row = $pdo->prepare("SELECT {$sel} FROM users WHERE id=:id");
    $row->execute([':id'=>$id]);
    $u = $row->fetch();
    if (!$u) bad('user not found');
    guard_protected_user($u, 'reset password for');

    $email = trim((string)($u['email'] ?? ''));
    if ($email === '') bad('user has no email on file');

    $temp = bin2hex(random_bytes(4));
    $algo = defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_DEFAULT;
    $hash = password_hash($temp, $algo);
    if ($hash === false) throw new RuntimeException('password_hash failed');

    $set = ["password_hash=:h", "updated_at=:u"];
    if (has_col($pdo,'must_change_password')) {
      $set[] = "must_change_password=1";
    }
    if (has_col($pdo,'temp_password_expires_at')) {
      $set[] = "temp_password_expires_at=DATE_ADD(:u, INTERVAL 7 DAY)";
    }
    if (has_col($pdo,'password_set_at')) {
      $set[] = "password_set_at=NULL";
    }

    $sql = "UPDATE users SET ".implode(', ', $set)." WHERE id=:id";
    $st = $pdo->prepare($sql);
    $st->execute([':h'=>$hash, ':u'=>now_utc(), ':id'=>$id]);

    $mailRes = send_credentials_email($mailCfg, $email, (string)$u['name'], (string)$u['username'], $temp, 'reset');

    echo json_encode([
      'ok'=>true,
      'mail'=>$mailRes,
      'temp_password'=>$temp,
      'must_change_password'=>true
    ]);
    exit;
  }

  if ($action === 'delete') {
    $id = (int)($body['id'] ?? 0);
    if ($id <= 0) bad('id required');

    $sel = "role, is_active";
    if (has_col($pdo,'is_system'))  $sel .= ", is_system";
    if (has_col($pdo,'is_managed')) $sel .= ", is_managed";

    $row = $pdo->prepare("SELECT {$sel} FROM users WHERE id=:id");
    $row->execute([':id'=>$id]);
    $u = $row->fetch();
    if (!$u) bad('user not found');
    guard_protected_user($u, 'delete');

    // Block deleting the last active owner
    if ((string)$u['role'] === 'owner' && (int)$u['is_active'] === 1) {
      $c = (int)$pdo->query("SELECT COUNT(*) AS c FROM users WHERE role='owner' AND is_active=1")->fetch()['c'];
      if ($c <= 1) bad('cannot delete the last active owner');
    }

    $del = $pdo->prepare("DELETE FROM users WHERE id=:id");
    $del->execute([':id'=>$id]);

    echo json_encode(['ok'=>true]); exit;
  }

  bad('unknown action');
} catch (Throwable $e) {
  http_response_code(500);
  echo json_encode(['error'=>'Unhandled','detail'=>$e->getMessage()]);
  exit;
}
