<?php
// One-time importer: /data/shop.json -> MySQL (shop + shop_hours with FK)
// Web: ?confirm=1 [&dry_run=1]
// CLI: php tools/migrate_shop_json_to_mysql.php --confirm [--dry_run]
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/../api/db.php'; // provides db(), now_utc(), iso8601_utc()

$IS_CLI  = (php_sapi_name() === 'cli');
$CONFIRM = $IS_CLI ? in_array('--confirm', $argv ?? [], true) : (($_GET['confirm'] ?? '') === '1');
$DRY_RUN = $IS_CLI ? in_array('--dry_run', $argv ?? [], true) : (isset($_GET['dry_run']) || isset($_GET['dry-run']));

function out($obj, int $code=200){
  http_response_code($code);
  echo json_encode($obj, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE);
  exit;
}

// Locate shop.json (same search style you use elsewhere)
$paths = [
  __DIR__.'/../data/shop.json',
  __DIR__.'/../../data/shop.json',
  __DIR__.'/../public/data/shop.json'
];
$jsonPath = null;
foreach ($paths as $p) { if (is_file($p)) { $jsonPath = $p; break; } }
if (!$jsonPath) out(['error'=>'shop.json not found','looked_in'=>$paths], 500);

$raw = file_get_contents($jsonPath);
if ($raw === false) out(['error'=>'Failed to read shop.json','path'=>$jsonPath], 500);

$data = json_decode($raw, true);
if (!is_array($data)) out(['error'=>'Invalid JSON (expected object)','path'=>$jsonPath], 500);

// Normalize fields (keep front-end shape)
$norm = [];
$norm['name']          = (string)($data['name'] ?? '');
$norm['legalName']     = (string)($data['legalName'] ?? '');
$norm['phone']         = (string)($data['phone'] ?? '');
$norm['email']         = (string)($data['email'] ?? '');
$norm['website']       = (string)($data['website'] ?? '');
$norm['taxId']         = (string)($data['taxId'] ?? '');
$norm['addr1']         = (string)($data['addr1'] ?? '');
$norm['addr2']         = (string)($data['addr2'] ?? '');
$norm['city']          = (string)($data['city'] ?? '');
$norm['state']         = (string)($data['state'] ?? '');
$norm['zip']           = (string)($data['zip'] ?? '');
$norm['country']       = (string)($data['country'] ?? '');
$norm['tz']            = (string)($data['tz'] ?? 'America/New_York');
$norm['taxRate']       = (float)($data['taxRate'] ?? 0);
$norm['laborRate']     = (float)($data['laborRate'] ?? 0);
$norm['invoiceFooter'] = (string)($data['invoiceFooter'] ?? '');
$payments              = (array)($data['payments'] ?? []);
$norm['payCard']       = !empty($payments['payCard']) ? 1 : 0;
$norm['payCash']       = !empty($payments['payCash']) ? 1 : 0;
$norm['payACH']        = !empty($payments['payACH'])  ? 1 : 0;
$norm['payFin']        = !empty($payments['payFin'])  ? 1 : 0;
$norm['logoPath']      = isset($data['logoPath']) && $data['logoPath'] !== '' ? (string)$data['logoPath'] : null;

// Hours (Mon..Sun → {open, close})
$days = ['Mon'=>1,'Tue'=>2,'Wed'=>3,'Thu'=>4,'Fri'=>5,'Sat'=>6,'Sun'=>7];
$hoursIn = (array)($data['hours'] ?? []);
$hoursNorm = [];
foreach ($days as $dow=>$ord) {
  $h = (array)($hoursIn[$dow] ?? []);
  $open  = array_key_exists('open',$h)  ? ($h['open']  !== '' ? (string)$h['open']  : null) : null;
  $close = array_key_exists('close',$h) ? ($h['close'] !== '' ? (string)$h['close'] : null) : null;
  $hoursNorm[$dow] = ['open'=>$open, 'close'=>$close, 'ord'=>$ord];
}

// Preview when not confirmed
if (!$CONFIRM) {
  out([
    'note'  => 'No-op. Append ?confirm=1 (or --confirm) to import. Add &dry_run=1 for a preview.',
    'path'  => $jsonPath,
    'keys'  => array_keys($data),
    'hours' => array_map(fn($x)=>['open'=>$x['open'],'close'=>$x['close']], $hoursNorm),
  ]);
}

$pdo = db();

// Ensure schema (idempotent) + retrofit of FK/indexes if needed
$ddl = [
  "CREATE TABLE IF NOT EXISTS shop (
    id              TINYINT UNSIGNED NOT NULL PRIMARY KEY,
    name            VARCHAR(100) NOT NULL DEFAULT '',
    legal_name      VARCHAR(150) DEFAULT NULL,
    phone           VARCHAR(40)  DEFAULT NULL,
    email           VARCHAR(150) DEFAULT NULL,
    website         VARCHAR(200) DEFAULT NULL,
    tax_id          VARCHAR(40)  DEFAULT NULL,
    addr1           VARCHAR(120) DEFAULT NULL,
    addr2           VARCHAR(120) DEFAULT NULL,
    city            VARCHAR(80)  DEFAULT NULL,
    state           VARCHAR(30)  DEFAULT NULL,
    zip             VARCHAR(20)  DEFAULT NULL,
    country         VARCHAR(60)  DEFAULT NULL,
    tz              VARCHAR(64)  NOT NULL DEFAULT 'America/New_York',
    tax_rate        DECIMAL(6,3)  NOT NULL DEFAULT 0.000,
    labor_rate      DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    invoice_footer  MEDIUMTEXT NULL,
    pay_card        TINYINT(1) NOT NULL DEFAULT 0,
    pay_cash        TINYINT(1) NOT NULL DEFAULT 0,
    pay_ach         TINYINT(1) NOT NULL DEFAULT 0,
    pay_fin         TINYINT(1) NOT NULL DEFAULT 0,
    logo_path       VARCHAR(512) DEFAULT NULL,
    created_at      DATETIME NOT NULL,
    updated_at      DATETIME NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
  "CREATE TABLE IF NOT EXISTS shop_hours (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    shop_id     TINYINT UNSIGNED NOT NULL,
    dow         ENUM('Mon','Tue','Wed','Thu','Fri','Sat','Sun') NOT NULL,
    open_time   TIME NULL,
    close_time  TIME NULL,
    sort_order  TINYINT UNSIGNED NOT NULL,
    created_at  DATETIME NOT NULL,
    updated_at  DATETIME NOT NULL,
    UNIQUE KEY uniq_shop_dow (shop_id, dow),
    KEY idx_shop_hours_shop (shop_id),
    CONSTRAINT fk_shop_hours_shop FOREIGN KEY (shop_id) REFERENCES shop(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci",
];
foreach ($ddl as $sql) {
  try { $pdo->exec($sql); }
  catch (Throwable $e) { out(['error'=>'DDL failed','sql'=>$sql,'detail'=>$e->getMessage()], 500); }
}

// Retrofit in case of older structure (tolerate re-runs)
try { $pdo->exec("ALTER TABLE shop_hours ADD COLUMN shop_id TINYINT UNSIGNED NULL"); } catch (Throwable $e) {}
try { $pdo->exec("UPDATE shop_hours SET shop_id=1 WHERE shop_id IS NULL"); } catch (Throwable $e) {}
try { $pdo->exec("ALTER TABLE shop_hours MODIFY shop_id TINYINT UNSIGNED NOT NULL"); } catch (Throwable $e) {}
try { $pdo->exec("ALTER TABLE shop_hours ADD CONSTRAINT fk_shop_hours_shop FOREIGN KEY (shop_id) REFERENCES shop(id) ON DELETE CASCADE"); } catch (Throwable $e) {}
try { $pdo->exec("CREATE UNIQUE INDEX uniq_shop_dow ON shop_hours (shop_id, dow)"); } catch (Throwable $e) {}
try { $pdo->exec("CREATE INDEX idx_shop_hours_shop ON shop_hours (shop_id)"); } catch (Throwable $e) {}
try { $pdo->exec("DROP INDEX uniq_dow ON shop_hours"); } catch (Throwable $e) {}

// Prepared statements
$now = now_utc();

// Upsert shop row (id=1)
$sqlShop = "
  INSERT INTO shop
    (id, name, legal_name, phone, email, website, tax_id, addr1, addr2, city, state, zip, country, tz,
     tax_rate, labor_rate, invoice_footer, pay_card, pay_cash, pay_ach, pay_fin, logo_path, created_at, updated_at)
  VALUES
    (1, :name, :legal_name, :phone, :email, :website, :tax_id, :addr1, :addr2, :city, :state, :zip, :country, :tz,
     :tax_rate, :labor_rate, :invoice_footer, :pay_card, :pay_cash, :pay_ach, :pay_fin, :logo_path, :c, :u)
  ON DUPLICATE KEY UPDATE
    name=VALUES(name), legal_name=VALUES(legal_name), phone=VALUES(phone), email=VALUES(email),
    website=VALUES(website), tax_id=VALUES(tax_id), addr1=VALUES(addr1), addr2=VALUES(addr2), city=VALUES(city),
    state=VALUES(state), zip=VALUES(zip), country=VALUES(country), tz=VALUES(tz),
    tax_rate=VALUES(tax_rate), labor_rate=VALUES(labor_rate), invoice_footer=VALUES(invoice_footer),
    pay_card=VALUES(pay_card), pay_cash=VALUES(pay_cash), pay_ach=VALUES(pay_ach), pay_fin=VALUES(pay_fin),
    logo_path=COALESCE(VALUES(logo_path), logo_path), updated_at=VALUES(updated_at)
";
$stShop = $pdo->prepare($sqlShop);

// Upsert 7 rows in shop_hours (unique on shop_id,dow)
$sqlHour = "
  INSERT INTO shop_hours (shop_id, dow, open_time, close_time, sort_order, created_at, updated_at)
  VALUES (1, :dow, :open, :close, :ord, :c, :u)
  ON DUPLICATE KEY UPDATE
    open_time=VALUES(open_time), close_time=VALUES(close_time),
    sort_order=VALUES(sort_order), updated_at=VALUES(updated_at)
";
$stHour = $pdo->prepare($sqlHour);

// DRY RUN: show preview of what will be written
if ($DRY_RUN) {
  $preview = [
    'shop_row' => [
      'id' => 1,
      'name' => $norm['name'],
      'legal_name' => $norm['legalName'],
      'phone' => $norm['phone'],
      'email' => $norm['email'],
      'website' => $norm['website'],
      'tax_id' => $norm['taxId'],
      'addr1' => $norm['addr1'],
      'addr2' => $norm['addr2'],
      'city' => $norm['city'],
      'state'=> $norm['state'],
      'zip'  => $norm['zip'],
      'country'=> $norm['country'],
      'tz' => $norm['tz'],
      'tax_rate' => $norm['taxRate'],
      'labor_rate'=> $norm['laborRate'],
      'invoice_footer'=> $norm['invoiceFooter'],
      'pay_card'=> $norm['payCard'],
      'pay_cash'=> $norm['payCash'],
      'pay_ach' => $norm['payACH'],
      'pay_fin' => $norm['payFin'],
      'logo_path'=> $norm['logoPath'],
    ],
    'hours' => array_map(fn($x)=>['open'=>$x['open'],'close'=>$x['close'],'sort_order'=>$x['ord']], $hoursNorm),
  ];
  out(['note'=>'DRY RUN (no DB writes)','path'=>$jsonPath,'preview'=>$preview]);
}

// Execute import
try {
  // Upsert shop row
  $stShop->execute([
    ':name' => $norm['name'],
    ':legal_name' => $norm['legalName'],
    ':phone' => $norm['phone'],
    ':email' => $norm['email'],
    ':website' => $norm['website'],
    ':tax_id' => $norm['taxId'],
    ':addr1' => $norm['addr1'],
    ':addr2' => $norm['addr2'],
    ':city' => $norm['city'],
    ':state'=> $norm['state'],
    ':zip'  => $norm['zip'],
    ':country'=> $norm['country'],
    ':tz'   => $norm['tz'],
    ':tax_rate' => $norm['taxRate'],
    ':labor_rate'=> $norm['laborRate'],
    ':invoice_footer'=> $norm['invoiceFooter'],
    ':pay_card'=> $norm['payCard'],
    ':pay_cash'=> $norm['payCash'],
    ':pay_ach' => $norm['payACH'],
    ':pay_fin' => $norm['payFin'],
    ':logo_path'=> $norm['logoPath'],
    ':c' => $now,
    ':u' => $now,
  ]);

  // Upsert hours (7 rows)
  $hoursUpserted = 0;
  foreach ($days as $dow=>$ord) {
    $open  = $hoursNorm[$dow]['open'];
    $close = $hoursNorm[$dow]['close'];
    $stHour->execute([':dow'=>$dow, ':open'=>$open, ':close'=>$close, ':ord'=>$ord, ':c'=>$now, ':u'=>$now]);
    $hoursUpserted++;
  }

  out([
    'ok'=>true,
    'path'=>$jsonPath,
    'shop_id'=>1,
    'hours_upserted'=>$hoursUpserted
  ]);
} catch (Throwable $e) {
  out(['error'=>'Import failed','detail'=>$e->getMessage()], 500);
}
