<?php
require_once __DIR__ . "/../config.php";
require_once __DIR__ . "/../lib/helpers.php";
handle_options_cors();
require_method(["GET"]);

require __DIR__ . '/_guard.php';
[$user, $csrf] = require_auth(db()); // or: require_auth(db(), ['owner','manager'])

$assets_path = __DIR__ . "/../data/assets.json";
$assets = read_json_file($assets_path, []);

$idsParam = $_GET['ids'] ?? "";
$format = strtolower($_GET['format'] ?? 'html'); // 'html' or 'pdf'
$ids = array_values(array_filter(array_map('trim', explode(',', $idsParam))));

$labels = [];
if ($ids){
  foreach ($assets as $a){
    if (in_array($a['assetId'] ?? '', $ids)){
      $labels[] = $a;
    }
  }
} else {
  $labels = $assets;
}

if ($format !== 'html'){
  // For now, fall back to HTML to avoid invalid PDFs.
  $format = 'html';
}

// HTML print sheet with QR images; browser can "Print to PDF"
header("Content-Type: text/html; charset=utf-8");
?><!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>ReliaPro Labels</title>
<style>
  body{font-family:Arial,Helvetica,sans-serif;margin:24px}
  .grid{display:grid;grid-template-columns:repeat(3, 1fr);gap:16px}
  .card{border:1px solid #ddd;border-radius:8px;padding:10px}
  .id{font-weight:bold;margin-bottom:4px}
  .meta{color:#555;font-size:12px;margin-bottom:6px}
  img{width:120px;height:120px}
  @media print{ .controls{display:none} }
</style>
</head>
<body>
  <div class="controls"><button onclick="window.print()">Print</button></div>
  <div class="grid">
  <?php foreach ($labels as $l):
    $assetId = $l['assetId'] ?? '';
    $name = $l['name'] ?? '';
    $location = $l['location'] ?? '';
    $url = rtrim($BASE_URL, "/") . "/asset.html?id=" . rawurlencode($assetId);
    $qr = "https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=" . urlencode($url);
  ?>
    <div class="card">
      <div class="id"><?php echo htmlspecialchars($assetId) ?> — <?php echo htmlspecialchars($name) ?></div>
      <div class="meta"><?php echo htmlspecialchars($location) ?></div>
      <img src="<?php echo $qr ?>" alt="QR">
      <div class="meta"><?php echo htmlspecialchars($url) ?></div>
    </div>
  <?php endforeach; ?>
  </div>
</body>
</html>
