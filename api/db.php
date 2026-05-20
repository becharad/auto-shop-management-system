<?php
declare(strict_types=1);

// Shared PDO + small date/ID helpers for ReliaPro.

function db(): PDO {
  static $pdo = null;
  if ($pdo instanceof PDO) return $pdo;

  $cfg = require __DIR__ . '/config.db.php';
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";

  $pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    PDO::MYSQL_ATTR_FOUND_ROWS   => true,
  ]);

  // Optional: set sane SQL modes if your host allows it.
  try {
    $pdo->exec("SET sql_mode='STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
  } catch (Throwable $e) {
    // ignore if not permitted
  }

  return $pdo;
}

function now_utc(): string {
  $dt = new DateTime('now', new DateTimeZone('UTC'));
  return $dt->format('Y-m-d H:i:s');
}

function iso8601_utc(string $datetime): string {
  // Input expected: 'YYYY-MM-DD HH:MM:SS' in UTC
  $dt = DateTime::createFromFormat('Y-m-d H:i:s', $datetime, new DateTimeZone('UTC'));
  return $dt ? $dt->format('c') : gmdate('c');
}

/**
 * next_customer_id
 * Uses sequences table row 'customers' to issue the next CUST-#### ID.
 * Safe for concurrent calls via transaction + row lock.
 */
function next_customer_id(PDO $pdo): string {
  $pdo->beginTransaction();
  try {
    // Lock the row (or detect missing)
    $row = $pdo->query("SELECT value FROM sequences WHERE name='customers' FOR UPDATE")->fetch();

    if (!$row) {
      // Create sequence if missing; fallback derive from existing IDs
      $maxNum = (int)($pdo->query("
        SELECT MAX(CAST(SUBSTRING_INDEX(id, '-', -1) AS UNSIGNED)) AS n
        FROM customers
      ")->fetch()['n'] ?? 0);

      $seed = max(1, $maxNum + 1);
      $ins = $pdo->prepare("INSERT INTO sequences (name, value) VALUES ('customers', :v)");
      $ins->execute([':v' => $seed]);
      $seq = $seed;
    } else {
      $seq = (int)$row['value'];
      $pdo->prepare("UPDATE sequences SET value = value + 1 WHERE name='customers'")->execute();
    }

    $pdo->commit();
    return sprintf('CUST-%04d', $seq);
  } catch (Throwable $e) {
    $pdo->rollBack();
    http_response_code(500);
    echo json_encode(['error' => 'Sequence failure', 'detail' => $e->getMessage()]);
    exit;
  }
}



function next_asset_id(PDO $pdo): string {
  $pdo->beginTransaction();
  try {
    $row = $pdo->query("SELECT value FROM sequences WHERE name='assets' FOR UPDATE")->fetch();
    if ($row) {
      $next = (int)$row['value'];
      $pdo->prepare("UPDATE sequences SET value = value + 1 WHERE name='assets'")->execute();
    } else {
      $max = (int)($pdo->query("SELECT MAX(CAST(SUBSTRING_INDEX(id,'-',-1) AS UNSIGNED)) AS n FROM assets")->fetch()['n'] ?? 0);
      $next = max(1, $max + 1);
      // store next+1 so subsequent calls advance
      $pdo->prepare("INSERT INTO sequences (name,value) VALUES ('assets', :v)")->execute([':v' => $next + 1]);
    }
    $pdo->commit();
    return sprintf('VEH-%04d', $next);
  } catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    http_response_code(500);
    echo json_encode(['error' => 'Sequence failure (assets)', 'detail' => $e->getMessage()]);
    exit;
  }
}

/**
 * Ensure 'assets' sequence will generate at least $minNext on the next call.
 * Use this when the client posts a specific id like VEH-0123 so server-side sequence stays ahead.
 */
function ensure_assets_seq_at_least(PDO $pdo, int $minNext): void {
  $pdo->beginTransaction();
  try {
    $row = $pdo->query("SELECT value FROM sequences WHERE name='assets' FOR UPDATE")->fetch();
    if ($row) {
      $cur = (int)$row['value'];
      if ($cur < $minNext) {
        $st = $pdo->prepare("UPDATE sequences SET value = :v WHERE name='assets'");
        $st->execute([':v' => $minNext]);
      }
    } else {
      $st = $pdo->prepare("INSERT INTO sequences (name,value) VALUES ('assets', :v)");
      $st->execute([':v' => $minNext]);
    }
    $pdo->commit();
  } catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    // Non-fatal: sequence sync failing shouldn't block the request
  }
}