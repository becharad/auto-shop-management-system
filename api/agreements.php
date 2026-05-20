<?php
// /api/agreements.php — SQL-backed agreements with original email flow
header('Content-Type: application/json');

// --- Load mail config (same as original) ---
$mailConfig = @require __DIR__ . '/config.mail.php';
if (!is_array($mailConfig)) $mailConfig = ['enabled' => false];

// ---------- DB ----------
function pdo_connect(): PDO {
  $cfg = require __DIR__ . '/config.db.php';
  $dsn = "mysql:host={$cfg['host']};dbname={$cfg['dbname']};charset={$cfg['charset']}";
  return new PDO($dsn, $cfg['user'], $cfg['pass'], [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
  ]);
}
function now_utc(): string { return gmdate('Y-m-d\TH:i:s\Z'); } // ISO-ish

// ---------- Helpers ----------
function normalize_type(string $t): string {
  $t = strtolower(trim($t));
  if (in_array($t, ['repair','repair_agreement','repair-language','repair_language'], true)) return 'repair';
  if (in_array($t, ['direction_to_pay','direction-to-pay','dtp','pay'], true)) return 'direction_to_pay';
  return 'repair';
}

function get_shop(PDO $pdo): array {
  try { return $pdo->query("SELECT * FROM shop WHERE id=1 LIMIT 1")->fetch() ?: []; }
  catch (Throwable $e) { return []; }
}
function shop_snapshot(PDO $pdo): array {
  $s = get_shop($pdo);
  $addr = trim(implode(', ', array_filter([
    $s['addr1'] ?? '', $s['addr2'] ?? '', $s['city'] ?? '', $s['state'] ?? '', $s['zip'] ?? '', $s['country'] ?? ''
  ])));
  return [
    'name' => (string)($s['name'] ?? ''),
    'legalName' => (string)($s['legal_name'] ?? ''),
    'phone' => (string)($s['phone'] ?? ''),
    'email' => (string)($s['email'] ?? ''),
    'website' => (string)($s['website'] ?? ''),
    'taxId' => (string)($s['tax_id'] ?? ''),
    'registrationNumber' => (string)($s['registration_number'] ?? ''),
    'address' => $addr,
  ];
}
function repair_default_body(PDO $pdo): string {
  try {
    $r = $pdo->query("SELECT body FROM shop_agreements WHERE shop_id=1 AND type='repair' LIMIT 1")->fetch();
    $body = (string)($r['body'] ?? '');
    if (trim($body) !== '') return $body;
  } catch (Throwable $e) {}
  return "I authorize inspection/diagnosis/repairs, including road testing. The shop may operate the vehicle for testing, inspection, or delivery. I grant a mechanic’s lien to secure repairs, storage, and supplies.\n\n"
       . "Estimates include parts and labor; taxes, supplies, and disposal fees may be additional. Parts may be new, OEM, remanufactured, or used unless otherwise noted. Customer-supplied parts carry no warranty.\n\n"
       . "By signing, I acknowledge the terms and authorize the work described and any reasonable supplemental charges after notification.";
}
function direction_to_pay_body(array $shopSnap, string $customerName): string {
  $legal = $shopSnap['legalName'] ?: ($shopSnap['name'] ?? '');
  $addr  = (string)($shopSnap['address'] ?? '');
  $reg   = (string)($shopSnap['registrationNumber'] ?? '');
  $tax   = (string)($shopSnap['taxId'] ?? '');
  $cn    = ($customerName !== '') ? $customerName : 'the undersigned';
  return "I {$cn} authorize direction to pay {$legal} of {$addr}. Shop registration number {$reg} / Federal tax ID number {$tax}.";
}

// ---------- Original email helpers (kept) ----------
function send_agreement_email($mailCfg, $agreement) {
  if (empty($mailCfg['enabled'])) return;
  if (empty($agreement['target']) || strtolower($agreement['channel'] ?? 'email') !== 'email') return;

  $base = rtrim($mailCfg['baseUrl'] ?? '', '/');
  $link = $base . '/public/agreement.html?token=' . urlencode($agreement['linkToken']);

  $subject = 'Please review and sign your repair agreement';
  if (($agreement['type'] ?? 'repair') === 'direction_to_pay') {
    $subject = 'Please review and sign your Direction to Pay';
  }

  if (class_exists('PHPMailer\PHPMailer\PHPMailer')) {
    $mail = new PHPMailer\PHPMailer\PHPMailer(true);
    try {
      $mail->isSMTP();
      $mail->Host       = $mailCfg['host'];
      $mail->Port       = $mailCfg['port'];
      $mail->SMTPAuth   = true;
      $mail->SMTPSecure = $mailCfg['secure'];
      $mail->Username   = $mailCfg['username'];
      $mail->Password   = $mailCfg['password'];
      $mail->setFrom($mailCfg['fromEmail'], $mailCfg['fromName']);
      $mail->addAddress($agreement['target']);
      $mail->Subject = $subject;
      $mail->isHTML(true);
      $mail->Body = "<p>Hello" .
        (empty($agreement['customerName']) ? '' : ' ' . htmlspecialchars($agreement['customerName'])) .
        ",</p>
        <p>Please review and sign your ".(($agreement['type']??'repair')==='direction_to_pay'?'Direction to Pay':'repair agreement')." by clicking the link below:</p>
        <p><a href=\"{$link}\">Sign Agreement</a></p>
        <p>If the link does not work, copy/paste this URL:</p>
        <p>{$link}</p>
        <p>Thank you.</p>";
      $mail->AltBody = "Please open this link to sign: {$link}";
      $mail->send();
    } catch (\Throwable $e) {
      // swallow
    }
    return;
  }

  $to      = $agreement['target'];
  $body    = "Hello" .
    (empty($agreement['customerName']) ? '' : ' ' . $agreement['customerName']) .
    ",\n\nPlease review and sign your ".(($agreement['type']??'repair')==='direction_to_pay'?'Direction to Pay':'repair agreement')." at this link:\n{$link}\n\nThank you.";
  $headers = "From: " . ($mailCfg['fromEmail'] ?? 'noreply@example.com') . "\r\n";
  @mail($to, $subject, $body, $headers);
}

function send_signed_agreement_link($mailCfg, $agreement) {
  if (empty($mailCfg['enabled'])) return;

  $to =
    $agreement['signMeta']['signerEmail'] ??
    $agreement['customerEmail'] ??
    $agreement['target'] ?? '';

  if (!$to) return;

  $base = rtrim($mailCfg['baseUrl'] ?? '', '/');
  $link = $base . '/public/agreement.html?token=' . urlencode($agreement['linkToken']) . '&lock=1';

  $subject = ($agreement['type'] ?? 'repair') === 'direction_to_pay'
    ? 'Your Direction to Pay was signed'
    : 'Your repair agreement was signed';

  $bodyHtml = "<p>Hi,</p>
  <p>We received your signature.</p>
  <p>You can view or print your signed copy here:</p>
  <p><a href=\"{$link}\">View signed agreement</a></p>
  <p>If the link doesn’t work, copy/paste this URL:</p>
  <p>{$link}</p>
  <p>Thank you.</p>";

  $bodyTxt = "Hi,\n\nWe received your signature.\n\nView/print it here:\n{$link}\n\nThank you.";

  if (class_exists('PHPMailer\PHPMailer\PHPMailer')) {
    $mail = new PHPMailer\PHPMailer\PHPMailer(true);
    try {
      $mail->isSMTP();
      $mail->Host       = $mailCfg['host'];
      $mail->Port       = $mailCfg['port'];
      $mail->SMTPAuth   = true;
      $mail->SMTPSecure = $mailCfg['secure'];
      $mail->Username   = $mailCfg['username'];
      $mail->Password   = $mailCfg['password'];
      $mail->setFrom($mailCfg['fromEmail'], $mailCfg['fromName']);
      $mail->addAddress($to);
      $mail->Subject = $subject;
      $mail->isHTML(true);
      $mail->Body    = $bodyHtml;
      $mail->AltBody = $bodyTxt;
      $mail->send();
    } catch (\Throwable $e) {}
    return;
  }
  $headers = "From: " . ($mailCfg['fromEmail'] ?? 'noreply@example.com') . "\r\n";
  @mail($to, $subject, $bodyTxt, $headers);
}

// ---------- JSON <-> API shapes ----------
function make_public_payload(array $row): array {
  $shopSnap = json_decode($row['shop_snapshot'] ?? 'null', true) ?: [];
  $custSnap = json_decode($row['customer_snapshot'] ?? 'null', true) ?: null;
  $vehSnap  = json_decode($row['vehicle_snapshot'] ?? 'null', true) ?: null;
  $signMeta = json_decode($row['sign_meta'] ?? 'null', true) ?: null;

  return [
    'id'               => (string)($row['code'] ?? ''),        // AGR-0001
    'type'             => (string)($row['type'] ?? 'repair'),
    'status'           => (string)($row['status'] ?? 'draft'),
    'channel'          => (string)($row['channel'] ?? 'email'),
    'target'           => (string)($row['target'] ?? ''),
    'linkToken'        => (string)($row['link_token'] ?? ''),
    'sentAt'           => (string)($row['sent_at'] ?? ''),
    'signedAt'         => (string)($row['signed_at'] ?? ''),
    'customerId'       => (string)($row['customer_id'] ?? ''),
    'customerName'     => (string)($row['customer_name'] ?? ''),
    'customerEmail'    => (string)($row['customer_email'] ?? ''),
    'customerPhone'    => (string)($row['customer_phone'] ?? ''),
    'customerAddress'  => (string)($row['customer_address'] ?? ''),
    'customer'         => $custSnap,
    'customerSnapshot' => $custSnap,
    'vehicle'          => $vehSnap,
    'shop'             => $shopSnap,
    'terms'            => null,
    'termsHtml'        => null,
    'termsText'        => (string)($row['terms_body'] ?? ''),
    'termsVersion'     => (string)($row['terms_version'] ?? ''),
    'insuranceCompany' => (string)($row['insurance_company'] ?? ''),
    'claimNumber'      => (string)($row['claim_number'] ?? ''),
    'signMeta'         => $signMeta,
    'signatureDataUrl' => (string)($row['signature_data'] ?? ''),
    'createdAt'        => (string)($row['created_at'] ?? ''),
    'updatedAt'        => (string)($row['updated_at'] ?? ''),
  ];
}

// ---------- Router ----------
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try { $pdo = pdo_connect(); }
catch (Throwable $e) { http_response_code(500); echo json_encode(['error'=>'db']); exit; }

if ($method === 'GET') {
  // Watcher probe (compat with original): return etag
  if (isset($_GET['version'])) {
    try {
      $r = $pdo->query("SELECT COALESCE(MAX(updated_at), '1970-01-01 00:00:00') AS u, COUNT(*) AS c FROM agreements")->fetch();
      $u = (string)($r['u'] ?? '1970-01-01 00:00:00');
      $c = (string)($r['c'] ?? '0');
      $etag = md5($u . '|' . $c);
    } catch (Throwable $e) { $etag = md5('empty'); }
    echo json_encode(['etag' => $etag]); exit;
  }

  // Single load by token
  if (isset($_GET['token'])) {
    $st = $pdo->prepare("SELECT * FROM agreements WHERE link_token=:t LIMIT 1");
    $st->execute([':t'=>trim((string)$_GET['token'])]);
    $row = $st->fetch();
    if (!$row) { http_response_code(404); echo json_encode(['error'=>'not found']); exit; }
    echo json_encode(make_public_payload($row)); exit;
  }

  // Single load by id (code like AGR-0001)
  if (isset($_GET['id'])) {
    $st = $pdo->prepare("SELECT * FROM agreements WHERE code=:c LIMIT 1");
    $st->execute([':c'=>trim((string)$_GET['id'])]);
    $row = $st->fetch();
    if (!$row) { http_response_code(404); echo json_encode(['error'=>'not found']); exit; }
    echo json_encode(make_public_payload($row)); exit;
  }

  // List by customerId (compat: returns a plain array)
  if (isset($_GET['customerId'])) {
    $cid = trim((string)$_GET['customerId']);
    $st = $pdo->prepare("SELECT * FROM agreements WHERE customer_id=:cid ORDER BY created_at DESC, id DESC LIMIT 100");
    $st->execute([':cid'=>$cid]);
    $out = [];
    foreach ($st->fetchAll() as $r) $out[] = make_public_payload($r);
    echo json_encode($out); exit;
  }

  // Default list (all, capped)
  $st = $pdo->query("SELECT * FROM agreements ORDER BY created_at DESC, id DESC LIMIT 100");
  $out = [];
  foreach ($st->fetchAll() as $r) $out[] = make_public_payload($r);
  echo json_encode($out); exit;
}

if ($method === 'POST') {
  $raw = file_get_contents('php://input') ?: '';
  $body = $raw !== '' ? json_decode($raw, true) : [];

  $action = (string)($body['action'] ?? '');

  // ----- SIGN (locks) -----
  if ($action === 'sign') {
    $token = (string)($body['token'] ?? '');
    $code  = (string)($body['id'] ?? '');
    if ($token === '' && $code === '') { http_response_code(400); echo json_encode(['error'=>'token or id required']); exit; }

    $row = null;
    if ($token !== '') { $st = $pdo->prepare("SELECT * FROM agreements WHERE link_token=:t LIMIT 1"); $st->execute([':t'=>$token]); $row = $st->fetch(); }
    if (!$row && $code!=='') { $st = $pdo->prepare("SELECT * FROM agreements WHERE code=:c LIMIT 1"); $st->execute([':c'=>$code]); $row = $st->fetch(); }
    if (!$row) { http_response_code(404); echo json_encode(['error'=>'not found']); exit; }
    if (($row['status'] ?? '') === 'signed') { echo json_encode(make_public_payload($row)); exit; }

    $name  = trim((string)($body['signerName'] ?? ''));
    $email = trim((string)($body['signerEmail'] ?? ''));
    $sig   = (string)($body['signatureDataUrl'] ?? '');
    if ($name === '' || $sig === '') { http_response_code(400); echo json_encode(['error'=>'missing signature or name']); exit; }

    $ip  = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? '';
    $ua  = $_SERVER['HTTP_USER_AGENT'] ?? '';
    $now = gmdate('Y-m-d H:i:s');

    $insco = (string)($body['insuranceCompany'] ?? '');
    $claim = (string)($body['claimNumber'] ?? '');

    $meta = [
      'ip' => $ip, 'ua' => $ua, 'signedAt' => now_utc(),
      'signerName' => $name, 'signerEmail' => $email,
      'signerPhone' => (string)($body['signerPhone'] ?? '')
    ];

    $upd = $pdo->prepare("
      UPDATE agreements
         SET status='signed', signed_at=:now,
             signature_data=:sig, sign_meta=:meta,
             customer_name = COALESCE(NULLIF(:name,''), customer_name),
             customer_email= COALESCE(NULLIF(:email,''), customer_email),
             insurance_company = NULLIF(:insco,''),
             claim_number      = NULLIF(:claim,''),
             updated_at=:now
       WHERE id=:id
       LIMIT 1
    ");
    $upd->execute([
      ':now'=>$now, ':sig'=>$sig, ':meta'=>json_encode($meta, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE),
      ':name'=>$name, ':email'=>$email, ':insco'=>$insco, ':claim'=>$claim, ':id'=>$row['id']
    ]);

    $st = $pdo->prepare("SELECT * FROM agreements WHERE id=:id LIMIT 1");
    $st->execute([':id'=>$row['id']]);
    $final = make_public_payload($st->fetch());

    // Send signed copy only when explicitly requested (compat)
    if (!empty($body['sendEmailCopy'])) {
      send_signed_agreement_link($mailConfig, $final);
    }

    echo json_encode($final); exit;
  }

  // ----- RESEND (email existing link; no new record) -----
  if (($body['action'] ?? '') === 'resend') {
    $code = trim((string)($body['id'] ?? '')); // e.g., AGR-0007
    if ($code === '') { http_response_code(400); echo json_encode(['error'=>'id required']); exit; }

    // load by code
    $st = $pdo->prepare("SELECT * FROM agreements WHERE code=:c LIMIT 1");
    $st->execute([':c'=>$code]);
    $row = $st->fetch();
    if (!$row) { http_response_code(404); echo json_encode(['error'=>'not found']); exit; }

    // pick email target: body.target -> row.target -> row.customer_email
    $target = trim((string)($body['target'] ?? '')) ?: (string)($row['target'] ?? '');
    if ($target === '') $target = (string)($row['customer_email'] ?? '');

    // update target (if provided) + bump updated_at
    $pdo->prepare("UPDATE agreements SET target=COALESCE(NULLIF(:t,''), target), updated_at=UTC_TIMESTAMP() WHERE id=:id")
        ->execute([':t'=>$target, ':id'=>$row['id']]);

    // reload and shape payload like your GET returns (so email template has what it needs)
    $st = $pdo->prepare("SELECT * FROM agreements WHERE id=:id LIMIT 1");
    $st->execute([':id'=>$row['id']]);
    $row2 = $st->fetch();

    // build the same payload your GET uses (or reuse your existing helper)
    $payload = make_public_payload($row2);
    $payload['target'] = $target;

    // send email using your existing helper (keeps original linkToken)
    send_agreement_email($mailConfig, $payload);

    echo json_encode($payload); exit;
  }

  // ----- SEND (always create NEW immutable record) -----
  if ($action === 'send') {
    $type = normalize_type((string)($body['type'] ?? 'repair'));
    $channel = 'email';
    $target  = (string)($body['target'] ?? '');

    // NEW: claim/estimate number acceptance
    $claimNumber = trim((string)(
      $body['claimNumber'] ??
      $body['claim_number'] ??
      $body['estimateNo'] ??
      $body['estimate_number'] ??
      ''
    ));

    // Require claim/estimate for repair agreements
    if ($type === 'repair' && $claimNumber === '') {
      http_response_code(400);
      echo json_encode(['error' => 'claimNumber required for repair agreements']);
      exit;
    }

    // Optional: allow insurance company to be sent (mostly for DTP use)
    $insuranceCompany = trim((string)(
      $body['insuranceCompany'] ??
      $body['insurance_company'] ??
      ''
    ));

    // customer bundle (keep original flattening)
    $snap = $body['customerSnapshot'] ?? ($body['customer'] ?? null);
    $flatName    = (string)($body['customerName']  ?? ($snap['name']  ?? ''));
    $flatEmail   = (string)($body['customerEmail'] ?? ($snap['email'] ?? ''));
    $flatPhone   = (string)($body['customerPhone'] ?? ($snap['phone'] ?? $snap['mobile'] ?? ''));
    $flatAddr    = (string)($body['customerAddress'] ?? '');

    if (!$flatAddr && is_array($snap) && isset($snap['address']) && is_array($snap['address'])) {
      $addr = $snap['address'];
      $flatAddr = implode(', ', array_filter([
        $addr['street'] ?? $addr['line1'] ?? $addr['address1'] ?? null,
        $addr['city']   ?? null,
        $addr['state']  ?? null,
        $addr['zip']    ?? null,
      ]));
    }

    $vehicle = isset($body['vehicle']) && is_array($body['vehicle']) ? $body['vehicle'] : null;

    // freeze terms
    $pdo->beginTransaction();
    try {
      $shopSnap = shop_snapshot($pdo);
      if ($type === 'repair') {
        $termsTitle = 'Repair Agreement Language';
        $termsBody  = repair_default_body($pdo);
        $termsVer   = 'repair-default';
      } else {
        $termsTitle = 'Direction to Pay';
        $termsBody  = direction_to_pay_body($shopSnap, $flatName);
        $termsVer   = 'direction-to-pay-v1';
      }

      $now = gmdate('Y-m-d H:i:s');
      $token = bin2hex(random_bytes(16));

      $ins = $pdo->prepare("
        INSERT INTO agreements
          (shop_id, type, status, channel, target, link_token, sent_at,
           customer_id, customer_name, customer_email, customer_phone, customer_address,
           customer_snapshot, vehicle_snapshot, shop_snapshot,
           terms_title, terms_body, terms_version,
           insurance_company, claim_number,
           created_at, updated_at)
        VALUES
          (1, :type, 'sent', :channel, :target, :token, :sent_at,
           :customer_id, :customer_name, :customer_email, :customer_phone, :customer_address,
           :customer_snapshot, :vehicle_snapshot, :shop_snapshot,
           :terms_title, :terms_body, :terms_version,
           NULLIF(:insurance_company,''), NULLIF(:claim_number,''),
           :now, :now)
      ");
      $ins->execute([
        ':type'=>$type, ':channel'=>$channel, ':target'=>$target, ':token'=>$token, ':sent_at'=>$now,
        ':customer_id'=> (string)($snap['id'] ?? $snap['customerId'] ?? ''),
        ':customer_name'=>$flatName, ':customer_email'=>$flatEmail, ':customer_phone'=>$flatPhone, ':customer_address'=>$flatAddr,
        ':customer_snapshot'=> $snap ? json_encode($snap, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE) : null,
        ':vehicle_snapshot' => $vehicle ? json_encode($vehicle, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE) : null,
        ':shop_snapshot'    => json_encode($shopSnap, JSON_UNESCAPED_SLASHES|JSON_UNESCAPED_UNICODE),
        ':terms_title'=>$termsTitle, ':terms_body'=>$termsBody, ':terms_version'=>$termsVer,
        ':insurance_company'=>$insuranceCompany,
        ':claim_number'=>$claimNumber,
        ':now'=>$now
      ]);
      $id = (int)$pdo->lastInsertId();
      $code = 'AGR-' . str_pad((string)$id, 4, '0', STR_PAD_LEFT);
      $pdo->prepare("UPDATE agreements SET code=:c WHERE id=:id")->execute([':c'=>$code, ':id'=>$id]);

      $st = $pdo->prepare("SELECT * FROM agreements WHERE id=:id LIMIT 1");
      $st->execute([':id'=>$id]);
      $row = $st->fetch();
      $pdo->commit();

      $payload = make_public_payload($row);
      // include type for email subject logic
      $payload['type'] = $type;

      // fire email using original helper
      send_agreement_email($mailConfig, $payload);

      echo json_encode($payload); exit;
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      http_response_code(500); echo json_encode(['error'=>'send failed','detail'=>$e->getMessage()]); exit;
    }
  }

  // ----- Generic draft create/update (optional legacy compat) -----
  // You can ignore this path in your UI; SQL flow mainly uses "send" and "sign".
  $now = gmdate('Y-m-d H:i:s');
  if (!empty($body['id'])) {
    // no-op in SQL mode; drafts aren’t used here
    echo json_encode(['ok'=>true,'note'=>'draft update ignored in SQL mode']); exit;
  } else {
    echo json_encode(['ok'=>true,'note'=>'draft create ignored in SQL mode']); exit;
  }
}

if ($method === 'DELETE') {
  // Optional: remove by id (code)
  $code = $_GET['id'] ?? '';
  if ($code === '') { http_response_code(400); echo json_encode(['error'=>'id required']); exit; }
  $st = $pdo->prepare("DELETE FROM agreements WHERE code=:c LIMIT 1");
  $st->execute([':c'=>$code]);
  echo json_encode(['ok'=>true]); exit;
}

http_response_code(405);
echo json_encode(['error'=>'method not allowed']);
