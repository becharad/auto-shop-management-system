<?php
/* =============================================================================
 * ReliaPro — Work Orders API (primary-store only, v2 model only)
 * File: /api/workorders.php
 * Last Revised: 2025-10-22 (respect taxable flags; prorate discount; search fix)
 *
 * Endpoints:
 *   GET    /api/workorders.php?id=WO-0001         → single record
 *   GET    /api/workorders.php[?q=]               → list (optional search)
 *   GET    /api/workorders.php?version=1          → {"etag","mtime","store"}
 *   POST   /api/workorders.php?action=calc        → {"calc":{...}} (preview, no write)
 *   POST   /api/workorders.php                    → create/update; recompute & persist calc
 *   DELETE /api/workorders.php?id=WO-0001         → delete
 *
 * Storage:
 *   Primary (only) write+read: /data/workorders.json
 *   Seq file:                  /data/workorders-seq.txt  (WO-0001, WO-0002, …)
 *
 * Notes:
 *   - V2 items model only:
 *       item: {
 *         id, problemCode, desc,
 *         parts: [{id,name,qty,unitCost}],
 *         partsQty, partUnitCost,
 *         laborHours, laborRate,
 *         extraCost,
 *         taxableParts=true, taxableLabor=false,
 *         decision, decisionNote, deleted
 *       }
 *   - Returns calc with both "other" and alias "fees" for UI.
 *   - POST ?id=... with X-HTTP-Method-Override: PATCH updates even if body omits id.
 * ============================================================================= */

header("Content-Type: application/json; charset=utf-8");
header("Access-Control-Allow-Origin: *");
header("Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS");
header(
    "Access-Control-Allow-Headers: Content-Type, Accept, X-HTTP-Method-Override, Authorization, X-CSRF-Token, X-CSRF, X-CSRF-TOKEN, X-Relia-Parts-Model, X-Relia-Recalc"
);

header("Cache-Control: no-store, no-cache, must-revalidate, max-age=0");
header("Pragma: no-cache");
header("Expires: 0");
if (strtoupper($_SERVER["REQUEST_METHOD"] ?? "GET") === "OPTIONS") {
    http_response_code(204);
    exit();
}

/* ---------- paths (primary only) ---------- */
$DATA = realpath(__DIR__ . "/../data") ?: __DIR__ . "/../data";
$PRIMARY = $DATA . "/workorders.json";
$SEQFILE = $DATA . "/workorders-seq.txt";
$UPLOAD_ROOT = $DATA . "/uploads/workorders";
require __DIR__ . '/_guard.php';
$pdo = db();

[$user, $csrf] = require_auth(db()); // or: require_auth(db(), ['owner','manager'])

/* ---------- utils ---------- */
function ensure_dir($p)
{
    if (!is_dir($p)) {
        @mkdir($p, 0775, true);
    }
}
function now_iso()
{
    return gmdate("Y-m-d\TH:i:s\Z");
}
function wo_upload_dir($woId)
{
    global $UPLOAD_ROOT;
    // e.g. /.../data/uploads/workorders/WO-0007/
    $dir = rtrim($UPLOAD_ROOT, "/") . "/" . $woId . "/";
    ensure_dir($dir);
    return $dir;
}

function save_wo_signature_from_dataurl($woId, $dataUrl) {
  if (!$dataUrl) return [null, null, null];
  if (strpos($dataUrl, 'data:image') !== 0) return [null, null, null];

  $parts = explode(',', $dataUrl, 2);
  if (count($parts) !== 2) return [null, null, null];

  $bin = base64_decode($parts[1]);
  if ($bin === false) return [null, null, null];

  $dir  = wo_upload_dir($woId);
  $file = $dir . "signature.png";
  @file_put_contents($file, $bin);

  $web = "/data/uploads/workorders/" . $woId . "/signature.png";

  // use the actual file mtime as "signed on"
  $ts  = @filemtime($file);
  $iso = $ts ? gmdate("Y-m-d\\TH:i:s\\Z", $ts) : now_iso();

  return [$file, $web, $iso];
}
function wo_signature_mtime_iso($woId) {
  if (!$woId) return null;
  $dir  = wo_upload_dir($woId);
  $file = $dir . "signature.png";
  if (!is_file($file)) return null;
  $ts = @filemtime($file);
  if (!$ts) return null;
  return gmdate("Y-m-d\\TH:i:s\\Z", $ts);
}
/* ---------- SQL store (replaces JSON store) ---------- */

if (!function_exists('now_utc')) {
    function now_utc(): string { return gmdate('Y-m-d H:i:s'); }
}
if (!function_exists('iso8601_utc')) {
    function iso8601_utc($ts) {
        if ($ts === null || $ts === '') return null;
        try {
            return (new DateTime($ts, new DateTimeZone('UTC')))->format('c');
        } catch (Throwable $e) {
            return (string)$ts;
        }
    }
}

function wo_table_exists($pdo) {
    try {
        $pdo->query("SELECT 1 FROM workorders LIMIT 1");
        return true;
    } catch (Throwable $e) {
        return false;
    }
}

function iso_to_mysql($iso) {
    if ($iso === null || $iso === '') return null;
    try {
        $dt = new DateTime($iso);
        $dt->setTimezone(new DateTimeZone('UTC'));
        return $dt->format('Y-m-d H:i:s');
    } catch (Throwable $e) {
        return null;
    }
}

function wo_row_to_payload($r) {
    $payload = [];
    if (isset($r['payload']) && $r['payload'] !== '') {
        $tmp = json_decode($r['payload'], true);
        if (is_array($tmp)) $payload = $tmp;
    }

    // Ensure legacy/top-level keys expected by UI
    if (!isset($payload['id'])) $payload['id'] = $r['id'] ?? '';
    if (!isset($payload['status'])) $payload['status'] = $r['status'] ?? 'request';
    if (!array_key_exists('assetId', $payload)) $payload['assetId'] = $r['asset_id'] ?? null;
    if (!array_key_exists('customerId', $payload)) $payload['customerId'] = $r['customer_id'] ?? null;
    if (!isset($payload['summary'])) $payload['summary'] = $r['summary'] ?? '';
    if (!isset($payload['assignedTo'])) $payload['assignedTo'] = $r['assigned_to'] ?? '';
    if (!array_key_exists('arrivalAt', $payload)) $payload['arrivalAt'] = $r['arrival_at'] ? iso8601_utc($r['arrival_at']) : null;
    if (!array_key_exists('dueDate', $payload)) $payload['dueDate'] = $r['due_date'] ? iso8601_utc($r['due_date']) : null;
    if (!array_key_exists('departureDate', $payload)) $payload['departureDate'] = $r['departure_date'] ? iso8601_utc($r['departure_date']) : null;
    if (!array_key_exists('mileageIn', $payload)) $payload['mileageIn'] = $r['mileage_in'] ?? null;
    if (!array_key_exists('mileageOut', $payload)) $payload['mileageOut'] = $r['mileage_out'] ?? null;

    if (!isset($payload['defaultLaborRate'])) $payload['defaultLaborRate'] = $r['default_labor_rate'] ?? null;
    if (!isset($payload['taxRate'])) $payload['taxRate'] = isset($r['tax_rate']) ? floatval($r['tax_rate']) : 0.0;
    if (!isset($payload['discount'])) $payload['discount'] = isset($r['discount']) ? floatval($r['discount']) : 0.0;
    if (!isset($payload['deposit'])) $payload['deposit'] = isset($r['deposit']) ? floatval($r['deposit']) : 0.0;

    if (empty($payload['createdAt']) && !empty($r['created_at'])) $payload['createdAt'] = iso8601_utc($r['created_at']);
    if (empty($payload['updatedAt']) && !empty($r['updated_at'])) $payload['updatedAt'] = iso8601_utc($r['updated_at']);

    return $payload;
}

function load_store() {
    global $pdo;
    if (!$pdo || !wo_table_exists($pdo)) return [null, []];

    $rows = $pdo->query("SELECT * FROM workorders ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
    $list = [];
    foreach ($rows as $r) {
        $list[] = wo_row_to_payload($r);
    }
    return [null, $list];
}

/**
 * save_store() keeps your existing POST/DELETE logic working:
 * it upserts every WO in $list and deletes rows missing from $list.
 */
function save_store($list) {
    global $pdo;
    if (!$pdo || !wo_table_exists($pdo)) return false;
    if (!is_array($list)) $list = [];

    // Existing ids in DB
    $existing = [];
    foreach ($pdo->query("SELECT id FROM workorders")->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $existing[(string)$r['id']] = true;
    }

    $seen = [];

    $sql = "INSERT INTO workorders
        (id, status, asset_id, customer_id, summary, assigned_to,
         arrival_at, due_date, departure_date,
         mileage_in, mileage_out, default_labor_rate,
         tax_rate, discount, deposit,
         payload, created_at, updated_at)
      VALUES
        (:id, :status, :asset_id, :customer_id, :summary, :assigned_to,
         :arrival_at, :due_date, :departure_date,
         :mileage_in, :mileage_out, :default_labor_rate,
         :tax_rate, :discount, :deposit,
         :payload, :created_at, :updated_at)
      ON DUPLICATE KEY UPDATE
         status=VALUES(status),
         asset_id=VALUES(asset_id),
         customer_id=VALUES(customer_id),
         summary=VALUES(summary),
         assigned_to=VALUES(assigned_to),
         arrival_at=VALUES(arrival_at),
         due_date=VALUES(due_date),
         departure_date=VALUES(departure_date),
         mileage_in=VALUES(mileage_in),
         mileage_out=VALUES(mileage_out),
         default_labor_rate=VALUES(default_labor_rate),
         tax_rate=VALUES(tax_rate),
         discount=VALUES(discount),
         deposit=VALUES(deposit),
         payload=VALUES(payload),
         updated_at=VALUES(updated_at)";

    $st = $pdo->prepare($sql);

    foreach ($list as $wo) {
        if (!is_array($wo)) continue;
        $id = strv($wo['id'] ?? '');
        if ($id === '') continue;

        $seen[$id] = true;

        $payload = json_encode($wo, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($payload === false) $payload = '{}';

        $st->execute([
            ':id' => $id,
            ':status' => strv($wo['status'] ?? 'request', 'request'),
            ':asset_id' => strv($wo['assetId'] ?? null, '') ?: null,
            ':customer_id' => strv($wo['customerId'] ?? null, '') ?: null,
            ':summary' => strv($wo['summary'] ?? ''),
            ':assigned_to' => strv($wo['assignedTo'] ?? ''),
            ':arrival_at' => iso_to_mysql($wo['arrivalAt'] ?? null),
            ':due_date' => iso_to_mysql($wo['dueDate'] ?? null),
            ':departure_date' => iso_to_mysql($wo['departureDate'] ?? null),
            ':mileage_in' => array_key_exists('mileageIn', $wo) && $wo['mileageIn'] !== null ? intval($wo['mileageIn']) : null,
            ':mileage_out' => array_key_exists('mileageOut', $wo) && $wo['mileageOut'] !== null ? intval($wo['mileageOut']) : null,
            ':default_labor_rate' => array_key_exists('defaultLaborRate', $wo) ? num($wo['defaultLaborRate'], 0) : null,
            ':tax_rate' => isset($wo['taxRate']) ? num($wo['taxRate'], 0) : num($wo['billing']['taxRate'] ?? 0, 0),
            ':discount' => num($wo['discount'] ?? ($wo['billing']['discount'] ?? 0), 0),
            ':deposit' => num($wo['deposit'] ?? ($wo['billing']['deposit'] ?? 0), 0),
            ':payload' => $payload,
            ':created_at' => iso_to_mysql($wo['createdAt'] ?? null) ?: now_utc(),
            ':updated_at' => iso_to_mysql($wo['updatedAt'] ?? null) ?: now_utc(),
        ]);
    }

    // Delete anything not present anymore
    $toDelete = array_values(array_diff(array_keys($existing), array_keys($seen)));
    if ($toDelete) {
        $in = implode(',', array_fill(0, count($toDelete), '?'));
        $dk = $pdo->prepare("DELETE FROM workorders WHERE id IN ($in)");
        $dk->execute($toDelete);
    }

    return true;
}


/* ---------- seq ---------- */
function next_wo_id()
{
    global $pdo;

    // sequences table is created by db_deploy_min (0001_customers)
    if ($pdo) {
        try {
            $pdo->exec("INSERT IGNORE INTO sequences (name, value) VALUES ('workorders', 0)");
            $pdo->beginTransaction();
            $pdo->exec("UPDATE sequences SET value=value+1 WHERE name='workorders'");
            $n = (int) $pdo
                ->query("SELECT value FROM sequences WHERE name='workorders' LIMIT 1")
                ->fetchColumn();
            $pdo->commit();

            if ($n > 0) {
                return sprintf("WO-%04d", $n);
            }
        } catch (Throwable $e) {
            try { if ($pdo->inTransaction()) $pdo->rollBack(); } catch (Throwable $__) {}
            // fall through to scan
        }
    }

    // Fallback: max suffix from DB
    $maxN = 0;
    if ($pdo && wo_table_exists($pdo)) {
        try {
            $rows = $pdo->query("SELECT id FROM workorders")->fetchAll(PDO::FETCH_COLUMN, 0);
            foreach ($rows as $id) {
                if (preg_match('/^WO-(\d+)$/', (string)$id, $m)) {
                    $v = (int)$m[1];
                    if ($v > $maxN) $maxN = $v;
                }
            }
        } catch (Throwable $e) {}
    }
    $maxN++;
    return sprintf("WO-%04d", $maxN);
}


/* ---------- helpers ---------- */
function num($v, $d = 0.0)
{
    return is_numeric($v) ? floatval($v) : $d;
}
function strv($v, $d = "")
{
    $s = is_string($v) ? $v : (is_numeric($v) ? (string) $v : "");
    return $s !== "" ? $s : $d;
}
function normalize_tax_fraction($v)
{
    if (!isset($v) || $v === "") {
        return 0.0;
    }
    $t = floatval($v);
    if ($t < 0) {
        $t = 0.0;
    }
    if ($t > 1.0) {
        $t = $t / 100.0;
    }
    return $t;
}
function read_body_json()
{
    $raw = file_get_contents("php://input");
    $js = json_decode($raw, true);
    return is_array($js) ? $js : [];
}
function wo_pick_signer_name($body, $existing = null)
{
    // 1) flat keys the UI might send
    $candidates = [
        "signerName",
        "signatureName",
        "signedBy",
        "sigName",
        "signature_by",
        "wo_sig_name",
    ];
    foreach ($candidates as $k) {
        if (!empty($body[$k])) {
            return trim((string) $body[$k]);
        }
    }

    // 2) nested signatures.customer.by
    if (
        isset($body["signatures"]["customer"]["by"]) &&
        $body["signatures"]["customer"]["by"] !== ""
    ) {
        return trim((string) $body["signatures"]["customer"]["by"]);
    }
    if (
        isset($body["signatures"]["customer"]["name"]) &&
        $body["signatures"]["customer"]["name"] !== ""
    ) {
        return trim((string) $body["signatures"]["customer"]["name"]);
    }

    // 3) fall back to existing record (so updates don’t wipe it)
    if (
        isset($existing["signatures"]["customer"]["by"]) &&
        $existing["signatures"]["customer"]["by"] !== ""
    ) {
        return trim((string) $existing["signatures"]["customer"]["by"]);
    }
    if (
        isset($existing["signatures"]["customer"]["name"]) &&
        $existing["signatures"]["customer"]["name"] !== ""
    ) {
        return trim((string) $existing["signatures"]["customer"]["name"]);
    }

    return "";
}
function wo_signature_dataurl_from_disk($woId)
{
    if (!$woId) {
        return null;
    }
    $dir = wo_upload_dir($woId);
    $file = $dir . "signature.png";
    if (!is_file($file)) {
        return null;
    }
    $bin = @file_get_contents($file);
    if ($bin === false) {
        return null;
    }
    $b64 = base64_encode($bin);
    return "data:image/png;base64," . $b64;
}

/* ---------- v2 item normalization ---------- */
function normalize_item_v2($it, $defaultLaborRate = null)
{
    $out = [
        "id" => strv($it["id"] ?? ""),
        "problemCode" => strv($it["problemCode"] ?? ""),
        "desc" => strv($it["desc"] ?? ""),
        "parts" => [],
        "partsQty" => array_key_exists("partsQty", $it)
            ? num($it["partsQty"], 0)
            : 0,
        "partUnitCost" => array_key_exists("partUnitCost", $it)
            ? num($it["partUnitCost"], 0)
            : 0,
        "laborHours" => array_key_exists("laborHours", $it)
            ? num($it["laborHours"], 0)
            : (array_key_exists("hours", $it)
                ? num($it["hours"], 0)
                : 0),
        "laborRate" => array_key_exists("laborRate", $it)
            ? num($it["laborRate"], 0)
            : (array_key_exists("rate", $it)
                ? num($it["rate"], 0)
                : $defaultLaborRate ?? 0),
        "extraCost" => array_key_exists("extraCost", $it)
            ? num($it["extraCost"], 0)
            : (array_key_exists("amt", $it)
                ? num($it["amt"], 0)
                : 0),
        "taxableParts" => !!($it["taxableParts"] ?? true),
        "taxableLabor" => !!($it["taxableLabor"] ?? false),
        "decision" => strv($it["decision"] ?? "pending"),
        "decisionNote" => strv($it["decisionNote"] ?? ""),
        "deleted" => !!($it["deleted"] ?? false),
    ];
    if ($out["id"] === "") {
        $out["id"] =
            "ITM-" . strtoupper(substr(bin2hex(random_bytes(3)), 0, 6));
    }

    $partsIn = is_array($it["parts"] ?? null) ? $it["parts"] : [];
    foreach ($partsIn as $p) {
        $unitCost = array_key_exists("unitCost", $p)
            ? num($p["unitCost"], 0)
            : (array_key_exists("rate", $p)
                ? num($p["rate"], 0)
                : 0);
        $pp = [
            "id" => strv($p["id"] ?? ""),
            "name" => strv($p["name"] ?? ($p["title"] ?? "")),
            "qty" => array_key_exists("qty", $p) ? num($p["qty"], 0) : 0,
            "unitCost" => $unitCost,
        ];
        if ($pp["id"] === "") {
            $pp["id"] =
                "PRT-" . strtoupper(substr(bin2hex(random_bytes(3)), 0, 6));
        }
        $out["parts"][] = $pp;
    }
    return $out;
}

function _decision_is_excluded($it)
{
    $d = strtolower(trim((string) ($it["decision"] ?? "")));
    return in_array(
        $d,
        ["declined", "rejected", "reject", "no", "deny", "denied"],
        true
    );
}

/* === PATCH: centralized calc with proportional discount + originals (incl. balance) === */
function compute_workorder_calc($wo)
{
    $items = isset($wo["items"]) && is_array($wo["items"]) ? $wo["items"] : [];

    // Filter out deleted/declined
    $items = array_values(
        array_filter($items, function ($it) {
            if (!empty($it["deleted"])) {
                return false;
            }
            if (_decision_is_excluded($it)) {
                return false;
            }
            return true;
        })
    );

    // Buckets (pre-discount)
    $parts = 0.0;
    $labor = 0.0;
    $fees = 0.0;
    $taxableParts = 0.0;
    $taxableLabor = 0.0;

    foreach ($items as $it) {
        // Parts (v2 or legacy)
        $itemParts = 0.0;
        if (is_array($it["parts"] ?? null) && count($it["parts"]) > 0) {
            foreach ($it["parts"] as $p) {
                $qty = isset($p["qty"]) ? num($p["qty"], 0) : 0;
                $uc = isset($p["unitCost"]) ? num($p["unitCost"], 0) : 0;
                $itemParts += $qty * $uc;
            }
        } else {
            $qty = isset($it["partsQty"]) ? num($it["partsQty"], 0) : 0;
            $uc = isset($it["partUnitCost"]) ? num($it["partUnitCost"], 0) : 0;
            $itemParts += $qty * $uc;
        }
        $parts += $itemParts;
        if (!empty($it["taxableParts"])) {
            $taxableParts += $itemParts;
        }

        // Labor
        $rate = isset($it["laborRate"]) ? num($it["laborRate"], 0) : 0;
        $hrs = isset($it["laborHours"]) ? num($it["laborHours"], 0) : 0;
        $lineLabor = $rate * $hrs;
        $labor += $lineLabor;
        if (!empty($it["taxableLabor"])) {
            $taxableLabor += $lineLabor;
        }

        // Fees/Other (non-taxable by default)
        $fees += isset($it["extraCost"]) ? num($it["extraCost"], 0) : 0;
    }

    // Billing inputs
    $discount = num($wo["billing"]["discount"] ?? ($wo["discount"] ?? 0), 0);
    $deposit = num($wo["billing"]["deposit"] ?? ($wo["deposit"] ?? 0), 0);
    $paid = num($wo["billing"]["paid"] ?? ($wo["paidAmount"] ?? 0), 0);

    $preSubtotal = $parts + $labor + $fees;

    // Proportional discount allocations
    $allocParts = 0.0;
    $allocLabor = 0.0;
    $allocFees = 0.0;
    if ($discount > 0 && $preSubtotal > 0) {
        $r = $discount / $preSubtotal;
        $allocParts = min($parts, $parts * $r);
        $allocLabor = min($labor, $labor * $r);
        $allocFees = min($fees, $fees * $r);
        // rounding reconciliation
        $allocSum = $allocParts + $allocLabor + $allocFees;
        if (abs($allocSum - $discount) >= 0.01) {
            $maxKey = "parts";
            $maxVal = $parts;
            if ($labor >= $maxVal) {
                $maxKey = "labor";
                $maxVal = $labor;
            }
            if ($fees >= $maxVal) {
                $maxKey = "fees";
                $maxVal = $fees;
            }
            $delta = $discount - $allocSum;
            if ($maxKey === "parts") {
                $allocParts += $delta;
            } elseif ($maxKey === "labor") {
                $allocLabor += $delta;
            } else {
                $allocFees += $delta;
            }
        }
    }

    // After-discount category amounts (what's charged)
    $partsAfter = max(0, $parts - $allocParts);
    $laborAfter = max(0, $labor - $allocLabor);
    $feesAfter = max(0, $fees - $allocFees);

    // Tax rate (0-1 or 0-100 accepted)
    $taxFrac = isset($wo["taxRate"])
        ? normalize_tax_fraction($wo["taxRate"])
        : normalize_tax_fraction($wo["billing"]["taxRate"] ?? 0);

    // Tax base original (only checked items)
    $taxableBase0 = $taxableParts + $taxableLabor;

    // Discount reduces taxable base proportionally to composition
    $discountOnTaxable = 0.0;
    if ($discount > 0 && $preSubtotal > 0 && $taxableBase0 > 0) {
        $discountOnTaxable = $discount * ($taxableBase0 / $preSubtotal);
        if ($discountOnTaxable > $taxableBase0) {
            $discountOnTaxable = $taxableBase0;
        }
    }
    $taxableBase = max(0, $taxableBase0 - $discountOnTaxable);

    // === Originals (no discount) ===
    $subtotalOriginal = $preSubtotal;
    $taxOriginal = $taxableBase0 * $taxFrac;
    $totalOriginal = $subtotalOriginal + $taxOriginal;
    $balanceOriginal = max(0, $totalOriginal - $deposit - $paid);

    // === Charged (after discount) ===
    $subtotal = max(0, $preSubtotal - $discount);
    $tax = $taxableBase * $taxFrac;
    $total = $subtotal + $tax;
    $balance = max(0, $total - $deposit - $paid);

    return [
        // Legacy keys (pre-discount)
        "parts" => round($parts, 2),
        "labor" => round($labor, 2),
        "other" => round($fees, 2),
        "fees" => round($fees, 2),

        // Categories original vs charged
        "categories" => [
            "parts" => [
                "original" => round($parts, 2),
                "charged" => round($partsAfter, 2),
            ],
            "labor" => [
                "original" => round($labor, 2),
                "charged" => round($laborAfter, 2),
            ],
            "fees" => [
                "original" => round($fees, 2),
                "charged" => round($feesAfter, 2),
            ],
        ],

        // Discount transparency
        "discount" => round($discount, 2),
        "discountAlloc" => [
            "parts" => round($allocParts, 2),
            "labor" => round($allocLabor, 2),
            "fees" => round($allocFees, 2),
        ],
        "postDiscount" => [
            "parts" => round($partsAfter, 2),
            "labor" => round($laborAfter, 2),
            "fees" => round($feesAfter, 2),
        ],

        // Originals (no discount)
        "originalTotals" => [
            "subtotal" => round($subtotalOriginal, 2),
            "tax" => round($taxOriginal, 2),
            "total" => round($totalOriginal, 2),
            "balance" => round($balanceOriginal, 2),
        ],

        // Charged totals
        "subTotal" => round($subtotal, 2),
        "subtotal" => round($subtotal, 2),
        "taxRate" => $taxFrac,
        "tax" => round($tax, 2),
        "total" => round($total, 2),

        // Payments
        "deposit" => round($deposit, 2),
        "paid" => round($paid, 2),
        "balance" => round($balance, 2),

        // Transparency
        "taxableBase" => round($taxableBase, 2),
    ];
}
/* === END PATCH === */

/* === PATCH: ensure SAVE persists full calc (original + charged) ===
 Place this right before writing the WO to storage in your create/update path. */
$wo["calc"] = compute_workorder_calc($wo);
/* === END PATCH === */

/* ---------- canonical normalizer used by BOTH preview and persist ---------- */
function normalize_workorder($body, $existing = null)
{
    $now = now_iso();
    $billIn = is_array($body["billing"] ?? null) ? $body["billing"] : [];

    // choose/normalize tax
    $taxCandidate = array_key_exists("taxRate", $body)
        ? $body["taxRate"]
        : (array_key_exists("taxRate", $billIn)
            ? $billIn["taxRate"]
            : $existing["taxRate"] ?? ($existing["billing"]["taxRate"] ?? 0));
    $taxFrac = normalize_tax_fraction($taxCandidate);

    // discount/deposit/paid
    $discount = num(
        $billIn["discount"] ??
            ($body["discount"] ??
                ($existing["billing"]["discount"] ??
                    ($existing["discount"] ?? 0))),
        0
    );
    $deposit = num(
        $billIn["deposit"] ??
            ($body["deposit"] ??
                ($existing["billing"]["deposit"] ??
                    ($existing["deposit"] ?? 0))),
        0
    );
    $paid = num(
        $billIn["paid"] ??
            ($body["paidAmount"] ??
                ($existing["billing"]["paid"] ??
                    ($existing["paidAmount"] ?? 0))),
        0
    );

    // items
    $defaultLaborRate =
        isset($body["defaultLaborRate"]) && $body["defaultLaborRate"] !== ""
            ? num($body["defaultLaborRate"], 0)
            : $existing["defaultLaborRate"] ?? null;
    $itemsIn =
        isset($body["items"]) && is_array($body["items"])
            ? $body["items"]
            : $existing["items"] ?? [];
    $items = [];
    foreach ($itemsIn as $it) {
        $items[] = normalize_item_v2($it, $defaultLaborRate);
    }

    // assemble
    $wo = [
        "id" => strv($body["id"] ?? ($existing["id"] ?? "")),
        "createdAt" => $existing["createdAt"] ?? ($body["createdAt"] ?? $now),
        "updatedAt" => $now,
        "status" => strv(
            $body["status"] ?? ($existing["status"] ?? "request"),
            "request"
        ),
        "assetId" =>
            strv($body["assetId"] ?? ($existing["assetId"] ?? null)) ?: null,
        "customerId" =>
            strv($body["customerId"] ?? ($existing["customerId"] ?? null)) ?:
            null,
        "summary" => strv($body["summary"] ?? ($existing["summary"] ?? "")),
        "assignedTo" => strv(
            $body["assignedTo"] ?? ($existing["assignedTo"] ?? "")
        ),
        "arrivalAt" => array_key_exists("arrivalAt", $body)
            ? $body["arrivalAt"]
            : $existing["arrivalAt"] ?? null,
        "dueDate" => array_key_exists("dueDate", $body)
            ? $body["dueDate"]
            : $existing["dueDate"] ?? null,
        "departureDate" => array_key_exists("departureDate", $body)
            ? $body["departureDate"]
            : $existing["departureDate"] ?? null,
        "mileageIn" => array_key_exists("mileageIn", $body)
            ? ($body["mileageIn"] === ""
                ? null
                : num($body["mileageIn"], 0))
            : $existing["mileageIn"] ?? null,
        "mileageOut" => array_key_exists("mileageOut", $body)
            ? ($body["mileageOut"] === ""
                ? null
                : num($body["mileageOut"], 0))
            : $existing["mileageOut"] ?? null,
        "description" => array_key_exists("description", $body)
            ? strv($body["description"])
            : $existing["description"] ?? strv($body["notes"] ?? ""),
        "defaultLaborRate" => $defaultLaborRate,
        "taxRate" => $taxFrac,
        "discount" => $discount,
        "deposit" => $deposit,
        "items" => $items,
    ];

    // billing mirror (canonicalized)
    $currency = strv(
        $billIn["currency"] ??
            ($body["currency"] ??
                ($existing["billing"]["currency"] ??
                    ($existing["currency"] ?? "USD"))),
        "USD"
    );
    $bStatus = strv(
        $billIn["status"] ??
            ($body["status"] ?? ($existing["billing"]["status"] ?? "unbilled")),
        "unbilled"
    );
    $bMethod = strv(
        $billIn["method"] ??
            ($body["method"] ?? ($existing["billing"]["method"] ?? ""))
    );

    $wo["billing"] = [
        "taxRate" => $taxFrac,
        "discount" => $discount,
        "deposit" => $deposit,
        "paid" => $paid,
        "status" => $bStatus,
        "method" => $bMethod,
        "currency" => $currency,
    ];

    // --- signature passthrough so updates don’t wipe it ---
    $signerName = wo_pick_signer_name($body, $existing);

    // keep existing signatures if we have them
    if (isset($body["signatures"]) && is_array($body["signatures"])) {
        $wo["signatures"] = $body["signatures"];
    } elseif (
        isset($existing["signatures"]) &&
        is_array($existing["signatures"])
    ) {
        $wo["signatures"] = $existing["signatures"];
    } else {
        $wo["signatures"] = [];
    }

    // ensure we have the customer node
    if (
        !isset($wo["signatures"]["customer"]) ||
        !is_array($wo["signatures"]["customer"])
    ) {
        $wo["signatures"]["customer"] = [];
    }

    // only set if we actually got a name
    if ($signerName !== "") {
        $wo["signatures"]["customer"]["by"] = $signerName;
    }

    // also carry over a plain signatureUrl if client sent it (or keep existing)
    if (isset($body["signatureUrl"]) && $body["signatureUrl"] !== "") {
        $wo["signatureUrl"] = $body["signatureUrl"];
    } elseif (
        isset($existing["signatureUrl"]) &&
        $existing["signatureUrl"] !== ""
    ) {
        $wo["signatureUrl"] = $existing["signatureUrl"];
    }

    return $wo;
}

/* ---------- API routing ---------- */
$METHOD = strtoupper($_SERVER["REQUEST_METHOD"] ?? "GET");

if ($METHOD === "GET" && isset($_GET["version"])) {
    $etag = null;
    $mtime = null;

    try {
        if ($pdo && wo_table_exists($pdo)) {
            $row = $pdo->query("
                SELECT 
                    COUNT(*) AS c,
                    COALESCE(MAX(updated_at), '1970-01-01 00:00:00') AS m
                FROM workorders
            ")->fetch(PDO::FETCH_ASSOC);

            $c = (string)($row["c"] ?? "0");
            $m = (string)($row["m"] ?? "1970-01-01 00:00:00");
            $etag = '"' . sha1($c . "|" . $m) . '"';
            $mtime = iso8601_utc($m);
        }
    } catch (Throwable $e) { /* tolerate */ }

    echo json_encode([
        "etag" => $etag,
        "mtime" => $mtime,
        "store" => "mysql:workorders"
    ], JSON_UNESCAPED_SLASHES);
    exit();
}

if ($METHOD === "GET") {
    [$_p, $list] = load_store();
    if (isset($_GET["id"])) {
        $id = (string) $_GET["id"];
        foreach ($list as $w) {
            if (($w["id"] ?? "") === $id) {
                // --- hydrate signature for UI (do NOT persist) ---
                if (
                    empty($w["signatureDataUrl"]) &&
                    (!empty($w["signatureUrl"]) ||
                        !empty($w["signatures"]["customer"]["path"]))
                ) {
                    $dataUrl = wo_signature_dataurl_from_disk($w["id"]);
                    if ($dataUrl) {
                        $w["signatureDataUrl"] = $dataUrl;
                    }
                }

                  // NEW: hydrate 'at' from file mtime if missing
        if (
          (!isset($w['signatures']) || !is_array($w['signatures'])) ||
          (!isset($w['signatures']['customer']) || !is_array($w['signatures']['customer'])) ||
          empty($w['signatures']['customer']['at'])
        ) {
          $autoAt = wo_signature_mtime_iso($w['id']);
          if ($autoAt) {
            if (!isset($w['signatures']) || !is_array($w['signatures'])) $w['signatures'] = [];
            if (!isset($w['signatures']['customer']) || !is_array($w['signatures']['customer'])) $w['signatures']['customer'] = [];
            $w['signatures']['customer']['at'] = $autoAt;
          }
        }
                echo json_encode($w, JSON_UNESCAPED_SLASHES);
                exit();
            }
        }
        http_response_code(404);
        echo json_encode(["error" => "Not found"]);
        exit();
    }
    $q = trim((string) ($_GET["q"] ?? ""));
    if ($q !== "") {
        $needle = mb_strtolower($q);
        $list = array_values(
            array_filter($list, function ($w) use ($needle) {
                $blob = mb_strtolower(
                    json_encode([
                        $w["id"] ?? "",
                        $w["summary"] ?? "",
                        $w["status"] ?? "",
                        $w["assetId"] ?? "",
                        $w["customerId"] ?? "",
                        $w["assignedTo"] ?? "",
                    ])
                );
                return strpos($blob, $needle) !== false;
            })
        );
    }
    echo json_encode($list, JSON_UNESCAPED_SLASHES);
    exit();
}

/* ---------- Preview calc (shared pipeline) ---------- */
if ($METHOD === "POST" && ($_GET["action"] ?? "") === "calc") {
    $body = read_body_json();
    $norm = normalize_workorder($body, null);
    $calc = compute_workorder_calc($norm);
    echo json_encode(["calc" => $calc], JSON_UNESCAPED_SLASHES);
    exit();
}

/* ---------- Create / Update (shared pipeline) ---------- */
if ($METHOD === "POST") {
    [$storePath, $rows] = load_store();
    $rows = is_array($rows) ? $rows : [];

    $body = read_body_json();
    if (!is_array($body)) {
        http_response_code(400);
        echo json_encode(["error" => "Invalid JSON"]);
        exit();
    }

    $idFromQuery = strv($_GET["id"] ?? "", "");
    $idFromBody = strv($body["id"] ?? "", "");
    $id = $idFromBody !== "" ? $idFromBody : $idFromQuery;

    $isPatch =
        strtoupper($_SERVER["HTTP_X_HTTP_METHOD_OVERRIDE"] ?? "") === "PATCH";
    if ($isPatch && $id === "") {
        http_response_code(400);
        echo json_encode(["error" => "Missing id for PATCH"]);
        exit();
    }

    if ($id === "") {
        // CREATE
        $wo = normalize_workorder($body, null);
        $woId = next_wo_id();
        $wo["id"] = $woId;

        // signer name (optional, from many keys)
        $signerName = wo_pick_signer_name($body, null);

        // signature upload (optional)
      if (!empty($body['signatureDataUrl'])) {
  list($sigFile, $sigUrl, $sigAt) = save_wo_signature_from_dataurl($id, $body['signatureDataUrl']);
  if ($sigUrl) {
    $merged['signatureUrl'] = $sigUrl;
    if (!isset($merged['signatures']) || !is_array($merged['signatures'])) {
      $merged['signatures'] = [];
    }
    $merged['signatures']['customer'] = [
      'path' => $sigUrl,
      'by'   => $signerName,
      'at'   => $sigAt ?: now_iso(),   // ← use file mtime
    ];
  }
} else {
  // no new image, but maybe just a new typed name
  if ($signerName !== '') {
    if (!isset($merged['signatures']) || !is_array($merged['signatures'])) {
      $merged['signatures'] = [];
    }
    if (!isset($merged['signatures']['customer']) || !is_array($merged['signatures']['customer'])) {
      $merged['signatures']['customer'] = [];
    }
    $merged['signatures']['customer']['by'] = $signerName;
  }

  // also: if we have an image on disk but no 'at', fill it from mtime
  if (!empty($merged['signatures']['customer']['path']) && empty($merged['signatures']['customer']['at'])) {
    $autoAt = wo_signature_mtime_iso($id);
    if ($autoAt) {
      $merged['signatures']['customer']['at'] = $autoAt;
    }
  }
}


        // don’t persist base64
        unset($wo["signatureDataUrl"]);

        // calc...
        $calc = compute_workorder_calc($wo);
        $wo["calc"] = $calc;
        $wo["billing"]["calc"] = $calc;

        $rows[] = $wo;

        if (!save_store($rows)) {
            http_response_code(500);
            echo json_encode(["error" => "Failed to write store"]);
            exit();
        }
        // --- response hydration: give UI a data: url again ---
        $resp = $wo;
        if (
            !empty($wo["signatureUrl"]) ||
            !empty($wo["signatures"]["customer"]["path"])
        ) {
            $dataUrl = wo_signature_dataurl_from_disk($woId);
            if ($dataUrl) {
                $resp["signatureDataUrl"] = $dataUrl;
            }
        }

        echo json_encode($resp, JSON_UNESCAPED_SLASHES);
        exit();
    } else {
        // UPDATE or UPSERT
        $found = false;
        foreach ($rows as $i => $cur) {
            if (($cur["id"] ?? "") !== $id) {
                continue;
            }
            $found = true;

            $merged = normalize_workorder($body + ["id" => $id], $cur);
            $signerName = wo_pick_signer_name($body, $cur);
            if (!empty($body["signatureDataUrl"])) {
                list($sigFile, $sigUrl) = save_wo_signature_from_dataurl(
                    $id,
                    $body["signatureDataUrl"]
                );
                if ($sigUrl) {
                    $merged["signatureUrl"] = $sigUrl;
                    if (
                        !isset($merged["signatures"]) ||
                        !is_array($merged["signatures"])
                    ) {
                        $merged["signatures"] = [];
                    }
                    $merged["signatures"]["customer"] = [
                        "path" => $sigUrl,
                        "by" => $signerName, // <-- HERE
                        "at" => now_iso(),
                    ];
                }
            } else {
                // even if no new image, we might still have a new name
                if ($signerName !== "") {
                    if (
                        !isset($merged["signatures"]) ||
                        !is_array($merged["signatures"])
                    ) {
                        $merged["signatures"] = [];
                    }
                    if (
                        !isset($merged["signatures"]["customer"]) ||
                        !is_array($merged["signatures"]["customer"])
                    ) {
                        $merged["signatures"]["customer"] = [];
                    }
                    $merged["signatures"]["customer"]["by"] = $signerName;
                }
            }

            // don’t keep base64
            unset($merged["signatureDataUrl"]);

            // calc
            $calc = compute_workorder_calc($merged);
            $merged["calc"] = $calc;

            $merged["billing"]["calc"] = $calc;

            $rows[$i] = $merged;

            if (!save_store($rows)) {
                http_response_code(500);
                echo json_encode(["error" => "Failed to write store"]);
                exit();
            }
            $resp = $merged;
            if (
                !empty($merged["signatureUrl"]) ||
                !empty($merged["signatures"]["customer"]["path"])
            ) {
                $dataUrl = wo_signature_dataurl_from_disk($id);
                if ($dataUrl) {
                    $resp["signatureDataUrl"] = $dataUrl;
                }
            }

            echo json_encode($resp, JSON_UNESCAPED_SLASHES);
            exit();
        }

        // UPSERT if not found
        if (!$found) {
            $fake = normalize_workorder($body + ["id" => $id], null);
            $calc = compute_workorder_calc($fake);
            $fake["calc"] = $calc;
            $fake["billing"]["calc"] = $calc;

            $rows[] = $fake;
            if (!save_store($rows)) {
                http_response_code(500);
                echo json_encode(["error" => "Failed to write store"]);
                exit();
            }
            echo json_encode($fake, JSON_UNESCAPED_SLASHES);
            exit();
        }
    }
}

/* ---------- Delete ---------- */
if ($METHOD === "DELETE") {
    $id = strv($_GET["id"] ?? "");
    if ($id === "") {
        http_response_code(400);
        echo json_encode(["error" => "Missing id"]);
        exit();
    }
    [$_p, $rows] = load_store();
    $n0 = count($rows);
    $rows = array_values(
        array_filter($rows, fn($w) => ($w["id"] ?? "") !== $id)
    );
    if (count($rows) === $n0) {
        http_response_code(404);
        echo json_encode(["error" => "Not found"]);
        exit();
    }
    if (!save_store($rows)) {
        http_response_code(500);
        echo json_encode(["error" => "Failed to write store"]);
        exit();
    }
    echo json_encode(["ok" => true, "deleted" => $id], JSON_UNESCAPED_SLASHES);
    exit();
}

http_response_code(405);
echo json_encode(["error" => "Method not allowed"]);
