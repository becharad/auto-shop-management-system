<?php
/**
 * /api/upload.php — unified uploader
 *
 * Supports two modes:
 * (A) Inspection Runner mode (preferred)
 *     POST multipart/form-data with:
 *       - files[] (or file)
 *       - executionId (required)
 *       - assetId (optional but recommended)
 *       - idx (optional; step index)
 *       - kind (optional: image|video|audio; not used for path)
 *     Stores to:
 *       /data/uploads/assets/{assetId or no-asset}/inspections/{executionId}/<filename>
 *     Returns JSON array:
 *       [ { uri, url, fileUrl, name, type, size, idx, kind } ... ]
 *
 * (B) Legacy asset upload mode (back-compat with existing flows)
 *     POST fields:
 *       - scope: "asset-image" | "asset-doc"
 *       - assetId (required for asset-* scopes)
 *       - assetName (optional)
 *       - file (or files[] -> first item)
 *     Stores to:
 *       /data/uploads/assets/{ASSETID-asset-name}/{images|docs}/<filename>
 *     Returns JSON object (legacy shape):
 *       { ok:true, scope, url, fileUrl, name, size, folder }
 */
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
require __DIR__ . '/_guard.php';
[$user, $csrf] = require_auth(db()); // or: require_auth(db(), ['owner','manager'])

// -------- helpers --------
function fail(string $msg, int $code = 400): void {
  http_response_code($code);
  echo json_encode(['ok'=>false,'error'=>$msg], JSON_UNESCAPED_SLASHES);
  exit;
}
function slug(string $s): string {
  $s = @iconv('UTF-8','ASCII//TRANSLIT//IGNORE',$s);
  $s = strtolower((string)$s);
  $s = preg_replace('/[^a-z0-9]+/','-',$s);
  $s = preg_replace('/^-+|-+$/','',$s);
  return $s ?: 'item';
}
function ensure_dir(string $dir): void {
  if (is_dir($dir)) return;
  if (!@mkdir($dir, 0775, true) && !is_dir($dir)) {
    fail('Failed to create directory', 500);
  }
}
function public_uri(string $abs, string $docroot): string {
  $abs = str_replace('\\','/',$abs);
  $doc = rtrim(str_replace('\\','/',$docroot),'/');
  if ($doc && str_starts_with($abs, $doc)) {
    return substr($abs, strlen($doc));
  }
  // Fallback: assume /data is web-served
  if (preg_match('!(/data/.*)$!', $abs, $m)) return $m[1];
  return '/'.ltrim(basename($abs),'/');
}
function gather_files(): array {
  $items = [];
  if (isset($_FILES['files'])) {
    $F = $_FILES['files'];
    $n = is_array($F['name']) ? count($F['name']) : 0;
    for ($i=0; $i<$n; $i++) {
      $items[] = [
        'name'     => $F['name'][$i] ?? '',
        'type'     => $F['type'][$i] ?? '',
        'tmp_name' => $F['tmp_name'][$i] ?? '',
        'error'    => $F['error'][$i] ?? UPLOAD_ERR_NO_FILE,
        'size'     => $F['size'][$i] ?? 0,
      ];
    }
  } elseif (isset($_FILES['file'])) {
    $items[] = $_FILES['file'];
  }
  return $items;
}
function safe_ext(string $filename): string {
  $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
  return $ext !== '' ? $ext : 'bin';
}
function dedup_path(string $basePath): string {
  $p = $basePath; $i = 1;
  while (file_exists($p)) {
    $info = pathinfo($basePath);
    $p = $info['dirname'].'/'.$info['filename'].'-'.$i.(isset($info['extension'])&&$info['extension']!==''?'.'.$info['extension']:'');
    $i++;
  }
  return $p;
}

// -------- routing --------
$docroot = rtrim($_SERVER['DOCUMENT_ROOT'] ?? '', '/');
if ($docroot === '') { fail('Server misconfigured: no DOCUMENT_ROOT', 500); }

$executionId = isset($_POST['executionId']) ? preg_replace('/[^a-zA-Z0-9_\-]/','', (string)$_POST['executionId']) : '';
$assetId     = isset($_POST['assetId']) ? preg_replace('/[^a-zA-Z0-9_\-]/','', (string)$_POST['assetId']) : '';
$scope       = isset($_POST['scope']) ? (string)$_POST['scope'] : '';
$assetName   = isset($_POST['assetName']) ? (string)$_POST['assetName'] : '';
$idx         = isset($_POST['idx']) ? (int)preg_replace('/[^0-9]/','', (string)$_POST['idx']) : null;
$kind        = isset($_POST['kind']) ? (string)$_POST['kind'] : null;

$files = gather_files();
if (!count($files)) fail('No files uploaded', 422);

// Mode A — Inspection Runner
if ($executionId !== '') {
  $aid = $assetId !== '' ? $assetId : 'no-asset';
  $targetDir = $docroot."/data/uploads/assets/{$aid}/inspections/{$executionId}";
  ensure_dir($targetDir);

  $out = [];
  foreach ($files as $f) {
    if (($f['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) continue;

    $orig = $f['name'] ?: 'file';
    $ext  = safe_ext($orig);
    $base = slug(pathinfo($orig, PATHINFO_FILENAME));
    $dest = dedup_path($targetDir.'/'.$base.'.'.$ext);

    if (!@move_uploaded_file($f['tmp_name'], $dest)) {
      if (!@copy($f['tmp_name'], $dest)) continue;
      @unlink($f['tmp_name']);
    }
    $uri = public_uri($dest, $docroot);

    $out[] = [
      'attachmentId' => null,
      'uri'     => $uri,
      'url'     => $uri,
      'fileUrl' => $uri,
      'name'    => basename($dest),
      'type'    => (string)($f['type'] ?? ''),
      'size'    => (int)($f['size'] ?? 0),
      'idx'     => $idx,
      'kind'    => $kind,
    ];
  }

  echo json_encode($out, JSON_UNESCAPED_SLASHES);
  exit;
}

// Mode B — Legacy asset image/doc (unchanged behavior)
$UPLOAD_ROOT = $docroot.'/data/uploads/assets';
ensure_dir($UPLOAD_ROOT);

$assetIdClean = preg_replace('/[^a-zA-Z0-9_\-]/','', (string)$assetId);
if ($scope === 'asset-image' || $scope === 'asset-doc') {
  if ($assetIdClean === '') fail('assetId required for scope='.$scope, 422);
  $namePart = $assetName !== '' ? ('-'.slug($assetName)) : '';
  $bucket = ($scope === 'asset-image') ? 'images' : 'docs';
  $targetDir = $UPLOAD_ROOT.'/'.$assetIdClean.$namePart.'/'.$bucket;
} else {
  // generic misc bucket
  $targetDir = $docroot.'/data/uploads/misc';
}
ensure_dir($targetDir);

// Use first file for legacy shape
$f = $files[0];
if (($f['error'] ?? UPLOAD_ERR_OK) !== UPLOAD_ERR_OK) fail('Upload error', 400);

$orig = $f['name'] ?: 'file';
$ext  = safe_ext($orig);
$base = slug(pathinfo($orig, PATHINFO_FILENAME));
$dest = dedup_path($targetDir.'/'.$base.'.'.$ext);

if (!@move_uploaded_file($f['tmp_name'], $dest)) {
  if (!@copy($f['tmp_name'], $dest)) fail('Failed to store', 500);
  @unlink($f['tmp_name']);
}
$url = public_uri($dest, $docroot);
$resp = [
  'ok'      => true,
  'scope'   => $scope ?: 'misc',
  'url'     => $url,
  'fileUrl' => $url,
  'name'    => basename($dest),
  'size'    => (int)($f['size'] ?? 0),
  'folder'  => public_uri($targetDir, $docroot),
];
echo json_encode($resp, JSON_UNESCAPED_SLASHES);
