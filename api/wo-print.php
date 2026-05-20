<?php
// /api/wo-print.php
// ReliaPro — real PDF (FPDF) for work orders, data-hydrated

declare(strict_types=1);
error_reporting(E_ALL);
ini_set('display_errors', '1');

$ROOT = dirname(__DIR__);             // .../public_html
$LIB  = $ROOT . '/lib';
$DATA = $ROOT . '/data';

require $LIB . '/fpdf.php';
require $LIB . '/helpers.php';    // you said you have it

// ---------- helpers for data ----------

function rp_load_json_array(string $path): array {
    if (!is_file($path)) return [];
    $raw = file_get_contents($path);
    $j = json_decode($raw, true);
    return is_array($j) ? $j : [];
}

function rp_find_by_id(array $list, $id): ?array {
    if ($id === null || $id === '') return null;
    $sid = (string)$id;
    foreach ($list as $row) {
        $rid = $row['id'] ?? $row['workOrderId'] ?? $row['wo'] ?? $row['code'] ?? $row['customerId'] ?? null;
        if ($rid !== null && (string)$rid === $sid) {
            return $row;
        }
    }
    return null;
}

function rp_join(array $parts, string $sep = ' • '): string {
    return implode($sep, array_values(array_filter($parts, fn($v) => $v !== null && $v !== '')));
}

// yeah, same token you use in JS: [__RP_PARTS_B64__]...
function rp_parse_parts_from_desc(?string $desc): array {
    $s = $desc ?? '';
    if ($s === '') return [];
    if (!preg_match('/\[__RP_PARTS_B64__]([A-Za-z0-9+\/=]+)/', $s, $m)) {
        return [];
    }
    $b64 = $m[1] ?? '';
    if ($b64 === '') return [];
    $json = base64_decode($b64, true);
    if ($json === false) return [];
    $obj = json_decode($json, true);
    if (!is_array($obj)) return [];
    $parts = $obj['parts'] ?? [];
    if (!is_array($parts)) return [];
    $out = [];
    foreach ($parts as $p) {
        $qty  = (float)($p['qty'] ?? $p['quantity'] ?? 0);
        $rate = (float)($p['unitCost'] ?? $p['price'] ?? 0);
        $name = $p['name'] ?? $p['sku'] ?? 'Part';
        $out[] = [
            'type' => 'Part',
            'desc' => $name,
            'qty'  => $qty ?: 1,
            'rate' => $rate,
            'amt'  => $qty * $rate,
        ];
    }
    return $out;
}

function rp_money($n): string {
    return '$' . number_format((float)$n, 2);
}

// ---------- load data stores once ----------
$wo_all   = rp_load_json_array($DATA . '/workorders.json');
$cust_all = rp_load_json_array($DATA . '/customers.json');
$asset_all= rp_load_json_array($DATA . '/assets.json');
$shop     = rp_load_json_array($DATA . '/shop.json');

// ---------- ids from query ----------
$idsParam = $_GET['ids'] ?? '';
if ($idsParam === '') {
    http_response_code(400);
    echo 'missing ids';
    exit;
}
$ids = array_filter(array_map('trim', explode(',', $idsParam)));
if (!$ids) {
    http_response_code(400);
    echo 'no valid ids';
    exit;
}

// ---------- PDF ----------
class ReliaWOPrintPDF extends FPDF {
    public array $shop = [];

    function Header(): void {
        // we'll draw header per-page in the main script instead,
        // so leave this empty to avoid double headers
    }
}

$pdf = new ReliaWOPrintPDF('P', 'mm', 'Letter');
$pdf->SetMargins(10, 10, 10);
$pdf->SetAutoPageBreak(true, 12);
$pdf->shop = $shop;

// colors close to your print.css tone (dark text, light lines)
$lineGray = 200;

// ---------- loop work orders ----------
foreach ($ids as $woId) {
    $wo = rp_find_by_id($wo_all, $woId);

    $pdf->AddPage();
    $pdf->SetDrawColor($lineGray, $lineGray, $lineGray);

    if (!$wo) {
        $pdf->SetFont('Helvetica', 'B', 14);
        $pdf->Cell(0, 10, "Work Order {$woId} not found", 0, 1, 'L');
        continue;
    }

    // ---- hydrate customer ----
    // 1) embedded
    $cust = $wo['customer'] ?? null;
    // 2) via customerId
    if (!$cust && !empty($wo['customerId'])) {
        $cust = rp_find_by_id($cust_all, $wo['customerId']);
    }
    // ---- hydrate vehicle / asset ----
    $veh = $wo['vehicle'] ?? null;
    if (!$veh && !empty($wo['assetId'])) {
        $veh = rp_find_by_id($asset_all, $wo['assetId']);
    }

    // ---- HEADER ----
    $shopName = $shop['name'] ?? 'ReliaPro';
    $shopAddr = rp_join([
        $shop['addr1'] ?? null,
        $shop['addr2'] ?? null,
        rp_join([
            $shop['city'] ?? null,
            $shop['state'] ?? null,
            $shop['zip'] ?? null
        ], ' ')
    ], ', ');

    $pdf->SetFont('Helvetica', 'B', 14);
    $pdf->Cell(120, 7, $shopName, 0, 0, 'L');

    $pdf->SetFont('Helvetica', '', 10);
    $pdf->Cell(0, 5, 'ReliaPro Work Order', 0, 1, 'R');
    $pdf->SetFont('Helvetica', '', 9);
    if ($shopAddr) {
        $pdf->Cell(120, 5, $shopAddr, 0, 0, 'L');
    } else {
        $pdf->Cell(120, 5, '', 0, 0, 'L');
    }
    $pdf->Cell(0, 5, 'Date: ' . date('Y-m-d'), 0, 1, 'R');
    $pdf->Cell(120, 5, $shop['phone'] ?? '', 0, 0, 'L');
    $pdf->SetFont('Helvetica', 'B', 11);
    $pdf->Cell(0, 5, 'WO: ' . $woId, 0, 1, 'R');
    $pdf->Ln(2);

    // ---- IDENTITY GRID (3 blocks) ----
    $xStart = $pdf->GetX();
    $yStart = $pdf->GetY();

    $colW = 63; // 3 cols ~ 189mm
    $rowH = 5;

    // VEHICLE
    $pdf->SetFont('Helvetica', 'B', 10);
    $pdf->Cell($colW, 6, 'Vehicle', 1, 0, 'L');
    $pdf->SetFont('Helvetica', '', 9);
    $pdf->Cell($colW, 6, 'Customer', 1, 0, 'L');
    $pdf->Cell($colW, 6, 'Work Order', 1, 1, 'L');

    // build vehicle fields
    $vName = $veh['name']
        ?? rp_join([
            $veh['year'] ?? $veh['modelYear'] ?? null,
            $veh['make'] ?? null,
            $veh['model'] ?? null,
            $veh['trim'] ?? null
        ], ' ')
        ?? ($wo['vehicleLabel'] ?? '—');

    $vVIN  = $veh['vin'] ?? $wo['vin'] ?? '—';
    $vPlate= $veh['plate'] ?? $veh['license'] ?? $wo['plate'] ?? '—';
    $vMileage = $veh['mileage'] ?? (($wo['mileageIn'] ?? '') !== '' ? $wo['mileageIn'] : '—');

    $cName = $cust['name']
        ?? trim(($cust['firstName'] ?? '') . ' ' . ($cust['lastName'] ?? ''))
        ?? ($wo['customerLabel'] ?? '—');

    $cContact = rp_join([
        $cust['phone'] ?? $cust['mobile'] ?? null,
        $cust['email'] ?? null
    ]);

    $cAddr = rp_join([
        $cust['addr1'] ?? null,
        $cust['addr2'] ?? null,
        rp_join([
            $cust['city'] ?? null,
            $cust['state'] ?? null,
            $cust['zip'] ?? null
        ], ' ')
    ], ', ');

    $woStatus = $wo['status'] ?? '—';
    $woCreated= $wo['createdAt'] ?? $wo['created'] ?? '';
    $woArrival= $wo['arrivalDate'] ?? $wo['checkInDate'] ?? '';
    $woTech   = $wo['tech'] ?? $wo['technician'] ?? $wo['assignedTo'] ?? '—';
    $woSummary= $wo['summary'] ?? '';
    $woNotes  = $wo['description'] ?? '';

    // 4 lines of kvs
    $lines = max(4, 4);
    for ($i=0; $i<$lines; $i++) {
        // vehicle col
        $pdf->SetFont('Helvetica', '', 8);
        switch ($i) {
            case 0: $pdf->Cell($colW, $rowH, 'Name: ' . $vName, 1, 0, 'L'); break;
            case 1: $pdf->Cell($colW, $rowH, 'VIN: ' . $vVIN, 1, 0, 'L'); break;
            case 2: $pdf->Cell($colW, $rowH, 'Plate: ' . $vPlate, 1, 0, 'L'); break;
            case 3: $pdf->Cell($colW, $rowH, 'Mileage: ' . $vMileage, 1, 0, 'L'); break;
            default:$pdf->Cell($colW, $rowH, '', 1, 0, 'L'); break;
        }

        // customer col
        switch ($i) {
            case 0: $pdf->Cell($colW, $rowH, 'Name: ' . $cName, 1, 0, 'L'); break;
            case 1: $pdf->Cell($colW, $rowH, 'Contact: ' . ($cContact ?: '—'), 1, 0, 'L'); break;
            case 2: $pdf->Cell($colW, $rowH, 'Address: ' . ($cAddr ?: '—'), 1, 0, 'L'); break;
            default:$pdf->Cell($colW, $rowH, '', 1, 0, 'L'); break;
        }

        // work order col
        switch ($i) {
            case 0: $pdf->Cell($colW, $rowH, 'Status: ' . $woStatus, 1, 1, 'L'); break;
            case 1: $pdf->Cell($colW, $rowH, 'Created: ' . ($woCreated ?: '—'), 1, 1, 'L'); break;
            case 2: $pdf->Cell($colW, $rowH, 'Arrival: ' . ($woArrival ?: '—'), 1, 1, 'L'); break;
            case 3: $pdf->Cell($colW, $rowH, 'Tech: ' . $woTech, 1, 1, 'L'); break;
            default:$pdf->Cell($colW, $rowH, '', 1, 1, 'L'); break;
        }
    }
    $pdf->Ln(2);

    // ---- SUMMARY / NOTES like your .summary-grid ----
    if ($woSummary || $woNotes) {
        $pdf->SetFont('Helvetica', 'B', 10);
        $pdf->Cell(0, 5, 'Summary & Notes', 0, 1, 'L');
        $pdf->SetFont('Helvetica', '', 9);
        if ($woSummary) {
            $pdf->MultiCell(0, 4, 'Summary: ' . $woSummary, 0, 'L');
        }
        if ($woNotes) {
            $pdf->MultiCell(0, 4, 'Notes: ' . $woNotes, 0, 'L');
        }
        $pdf->Ln(1);
    }

    // ---- ITEMS (mirroring JS logic) ----
    $items = is_array($wo['items'] ?? null) ? $wo['items'] : [];
    $pdf->SetFont('Helvetica', 'B', 10);
    $pdf->Cell(0, 5, 'Itemized Work', 0, 1, 'L');

    // table headers
    $pdf->SetFont('Helvetica', 'B', 8);
    $pdf->Cell(8, 6, '#', 1, 0, 'C');
    $pdf->Cell(20, 6, 'Type', 1, 0, 'L');
    $pdf->Cell(75, 6, 'Description', 1, 0, 'L');
    $pdf->Cell(15, 6, 'Qty', 1, 0, 'R');
    $pdf->Cell(25, 6, 'Rate', 1, 0, 'R');
    $pdf->Cell(25, 6, 'Amount', 1, 1, 'R');

    $pdf->SetFont('Helvetica', '', 8);

    if (!$items) {
        $pdf->Cell(168, 6, 'No items listed on this work order.', 1, 1, 'L');
    } else {
        $i = 1;
        foreach ($items as $it) {
            // base description
            $pc   = $it['problemCode'] ?? $it['title'] ?? $it['desc'] ?? $it['description'] ?? "Work Item {$i}";
            $desc = $it['desc'] ?? $it['description'] ?? '';
            // parse embedded parts
            $partLines = rp_parse_parts_from_desc($desc);

            // ALSO consider explicit parts array
            if (empty($partLines) && !empty($it['parts']) && is_array($it['parts'])) {
                foreach ($it['parts'] as $p) {
                    $qty  = (float)($p['qty'] ?? $p['quantity'] ?? 0);
                    $rate = (float)($p['unitCost'] ?? $p['price'] ?? 0);
                    $name = $p['name'] ?? $p['sku'] ?? 'Part';
                    $partLines[] = [
                        'type' => 'Part',
                        'desc' => $name,
                        'qty'  => $qty ?: 1,
                        'rate' => $rate,
                        'amt'  => $qty * $rate,
                    ];
                }
            }

            // labor
            $lh = (float)($it['laborHours'] ?? 0);
            $lr = (float)($it['laborRate'] ?? 0);
            $laborLine = null;
            if ($lh > 0 || $lr > 0) {
                $laborLine = [
                    'type' => 'Labor',
                    'desc' => "Labor {$lh} hr @ " . rp_money($lr),
                    'qty'  => $lh,
                    'rate' => $lr,
                    'amt'  => $lh * $lr,
                ];
            }

            // fees
            $extra = (float)($it['extraCost'] ?? 0);
            $feeLine = null;
            if ($extra > 0) {
                $feeLine = [
                    'type' => 'Fee',
                    'desc' => 'Additional Charges',
                    'qty'  => 1,
                    'rate' => $extra,
                    'amt'  => $extra,
                ];
            }

            $lines = [];
            // header-ish line for the item
            $lines[] = [
                'type' => '',
                'desc' => $pc,
                'qty'  => '',
                'rate' => '',
                'amt'  => '',
                '__head' => true
            ];

            foreach ($partLines as $pl) $lines[] = $pl;
            if ($laborLine) $lines[] = $laborLine;
            if ($feeLine)   $lines[] = $feeLine;

            foreach ($lines as $ln) {
                if (!empty($ln['__head'])) {
                    // item header
                    $pdf->SetFont('Helvetica', 'B', 8);
                    $pdf->Cell(8, 6, $i, 1, 0, 'C');
                    $pdf->Cell(20, 6, '', 1, 0, 'L');
                    $pdf->Cell(75, 6, $ln['desc'], 1, 0, 'L');
                    $pdf->Cell(15, 6, '', 1, 0, 'R');
                    $pdf->Cell(25, 6, '', 1, 0, 'R');
                    $pdf->Cell(25, 6, '', 1, 1, 'R');
                    $pdf->SetFont('Helvetica', '', 8);
                } else {
                    $pdf->Cell(8, 6, '', 1, 0, 'C');
                    $pdf->Cell(20, 6, $ln['type'], 1, 0, 'L');
                    $pdf->Cell(75, 6, $ln['desc'], 1, 0, 'L');
                    $pdf->Cell(15, 6, $ln['qty'] !== '' ? number_format((float)$ln['qty'], 2) : '', 1, 0, 'R');
                    $pdf->Cell(25, 6, $ln['rate'] !== '' ? rp_money($ln['rate']) : '', 1, 0, 'R');
                    $pdf->Cell(25, 6, $ln['amt'] !== '' ? rp_money($ln['amt']) : '', 1, 1, 'R');
                }
            }

            $i++;
        }
    }

    $pdf->Ln(2);

    // ---- TOTALS (pulling from server calc) ----
    $calc = $wo['billing']['calc'] ?? $wo['calc'] ?? [];
    $cat  = $calc['categories'] ?? [];

    $origParts = (float)($cat['parts']['original'] ?? $calc['parts'] ?? 0);
    $origLabor = (float)($cat['labor']['original'] ?? $calc['labor'] ?? 0);
    $origFees  = (float)($cat['fees']['original']  ?? $calc['fees']  ?? $calc['other'] ?? 0);

    $chgParts  = (float)($cat['parts']['charged'] ?? $calc['parts'] ?? $origParts);
    $chgLabor  = (float)($cat['labor']['charged'] ?? $calc['labor'] ?? $origLabor);
    $chgFees   = (float)($cat['fees']['charged']  ?? $calc['fees']  ?? $origFees);

    $subtotal  = (float)($calc['subtotal'] ?? $calc['subTotal'] ?? 0);
    $tax       = (float)($calc['tax'] ?? 0);
    $taxRate   = (float)($calc['taxRate'] ?? $wo['billing']['taxRate'] ?? 0);
    $total     = (float)($calc['total'] ?? ($subtotal + $tax));

    $origTotals= $calc['originalTotals'] ?? [];
    $savedAmt  = max(0.0, (float)($origTotals['total'] ?? 0) - $total);

    $pdf->SetFont('Helvetica', 'B', 10);
    $pdf->Cell(0, 5, 'Totals', 0, 1, 'L');

    // table style
    $pdf->SetFont('Helvetica', '', 9);
    $wLabel = 40;
    $wVal   = 40;

    // parts
    $pdf->Cell($wLabel, 5, 'Parts (orig):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($origParts), 1, 0, 'R');
    $pdf->Cell($wLabel, 5, 'Parts (charged):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($chgParts), 1, 1, 'R');

    // labor
    $pdf->Cell($wLabel, 5, 'Labor (orig):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($origLabor), 1, 0, 'R');
    $pdf->Cell($wLabel, 5, 'Labor (charged):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($chgLabor), 1, 1, 'R');

    // fees
    $pdf->Cell($wLabel, 5, 'Fees (orig):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($origFees), 1, 0, 'R');
    $pdf->Cell($wLabel, 5, 'Fees (charged):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($chgFees), 1, 1, 'R');

    // subtotal, tax, total
    $pdf->Cell($wLabel, 5, 'Subtotal:', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($subtotal), 1, 0, 'R');
    $pdf->Cell($wLabel, 5, 'Tax (' . ($taxRate > 1 ? $taxRate : $taxRate * 100) . '%):', 1, 0, 'L');
    $pdf->Cell($wVal, 5, rp_money($tax), 1, 1, 'R');

    $pdf->SetFont('Helvetica', 'B', 10);
    $pdf->Cell($wLabel, 6, 'TOTAL:', 1, 0, 'L');
    $pdf->Cell($wVal, 6, rp_money($total), 1, 0, 'R');
    $pdf->SetFont('Helvetica', '', 9);
    $pdf->Cell($wLabel, 6, '', 1, 0, 'L');
    $pdf->Cell($wVal, 6, '', 1, 1, 'R');

    if ($savedAmt > 0.004) {
        $pdf->SetTextColor(0, 120, 0);
        $pdf->Cell(0, 5, 'You saved ' . rp_money($savedAmt) . '!', 0, 1, 'R');
        $pdf->SetTextColor(0, 0, 0);
    }

    $pdf->Ln(3);

    // ---- TERMS like your JS ----
    $terms = trim((string)($shop['invoiceFooter'] ?? ''));
    $pdf->SetFont('Helvetica', 'B', 10);
    $pdf->Cell(0, 5, 'Authorization & Terms', 0, 1, 'L');
    $pdf->SetFont('Helvetica', '', 8);
    if ($terms === '') {
        $pdf->MultiCell(0, 4,
            "I authorize the above inspection/diagnosis/repairs, including road testing. ".
            "You may operate the vehicle for testing, inspection, or delivery. ".
            "I grant a mechanic’s lien on the vehicle to secure the amount of repairs, storage, and supplies."
        );
    } else {
        $pdf->MultiCell(0, 4, $terms);
    }
    $pdf->Ln(6);
    // signature line
    $x = $pdf->GetX();
    $y = $pdf->GetY();
    $pdf->Line($x, $y, $x + 80, $y);
    $pdf->Ln(2);
    $pdf->Cell(80, 5, 'Customer Signature', 0, 1, 'L');
}

// ---------- output (download) ----------
$fname = 'ReliaPro-WO-' . implode('-', $ids) . '-' . date('Y-m-d') . '.pdf';
$pdf->Output('D', $fname);
exit;
