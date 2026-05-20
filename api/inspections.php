<?php
// inspections.php — workflows + executions (JSON storage)
// Compatible with builder.js, inspection-runner.js, and inspection drawers.
// Targeted fix in this revision:
//   • create_execution will RETURN an existing in_progress execution for the same
//     {assetId, workflowKey} (or explicit executionId) instead of creating a new one.
//   • Incremented IDs "INSP-0001" continue to be used (inspections.seq).
//   • submit_execution keeps updating in place (no duplicates).
//
// Endpoints preserved exactly:
//   GET : list_workflows, get_workflow, list_for_asset, list_results, get_execution
//   POST: upsert_workflow, create_execution, save_step, submit_execution
//
// Last Revised: 2025-10-05

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$ROOT = dirname(__DIR__);
$DATA_DIR = $ROOT . '/data';
@mkdir($DATA_DIR, 0775, true);

$WF_JSON  = $DATA_DIR . '/workflows.json';
$INS_JSON = $DATA_DIR . '/inspections.json';
$SEQ_FILE = $DATA_DIR . '/inspections.seq';
$LOG      = $DATA_DIR . '/server.log';

if (!file_exists($WF_JSON))  { @file_put_contents($WF_JSON, "[]"); }
if (!file_exists($INS_JSON)) { @file_put_contents($INS_JSON, "[]"); }

function log_msg($msg){ global $LOG; @file_put_contents($LOG, '['.date('c').'] inspections '.$msg.PHP_EOL, FILE_APPEND); }
function read_json($path){
  if (!file_exists($path)) return [];
  $raw = @file_get_contents($path);
  if ($raw === false || $raw === "") return [];
  $data = json_decode($raw, true);
  return is_array($data) ? $data : [];
}
function write_json_atomic($path, $arr){
  $fp = @fopen($path, 'c+'); if (!$fp) return "open failed";
  if (@flock($fp, LOCK_EX) === false) { fclose($fp); return "flock failed"; }
  $json = json_encode($arr, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
  if ($json === false) { @flock($fp, LOCK_UN); fclose($fp); return "json_encode failed"; }
  if (@ftruncate($fp, 0) === false) { @flock($fp, LOCK_UN); fclose($fp); return "ftruncate failed"; }
  if (@fwrite($fp, $json) === false) { @flock($fp, LOCK_UN); fclose($fp); return "fwrite failed"; }
  @fflush($fp); @flock($fp, LOCK_UN); fclose($fp); @chmod($path, 0664); return true;
}

// ---- Incremented ID helpers ----
function pad4($n){ $n = max(0, intval($n)); return str_pad((string)$n, 4, '0', STR_PAD_LEFT); }
function next_insp_id($seqFile, $inspectionsPath){
  $fh = @fopen($seqFile, 'c+');
  if ($fh && @flock($fh, LOCK_EX)) {
    $raw = stream_get_contents($fh);
    $val = is_numeric(trim($raw)) ? intval(trim($raw)) : 0;
    $val++; ftruncate($fh, 0); rewind($fh); fwrite($fh, (string)$val); fflush($fh);
    @flock($fh, LOCK_UN); fclose($fh);
    return 'INSP-'.pad4($val);
  }
  if ($fh) fclose($fh);

  $max = 0; $arr = read_json($inspectionsPath);
  foreach ($arr as $row) {
    $id = (string)($row['id'] ?? '');
    if (preg_match('/^INSP-(\d{1,})$/', $id, $m)) { $n=intval($m[1]); if ($n>$max) $max=$n; }
  }
  $max++; @file_put_contents($seqFile, (string)$max, LOCK_EX); @chmod($seqFile, 0664);
  return 'INSP-'.pad4($max);
}

// Legacy uuid (kept if you ever need it elsewhere)
function uuidv4(){
  $data = random_bytes(16);
  $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
  $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
  return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

/* ---------- Workflow helpers (unchanged) ---------- */
function wf_load(){ global $WF_JSON; return read_json($WF_JSON); }
function wf_find($key){
  if (!$key) return null;
  foreach (wf_load() as $wf) {
    if (($wf['key'] ?? '') === $key) return $wf;
  }
  return null;
}
function wf_pick_version($wf, $verNum = 0){
  if (!$wf) return null;
  $versions = $wf['versions'] ?? [];
  if ($verNum > 0) { foreach ($versions as $v){ if (intval($v['version'] ?? 0) === intval($verNum)) return $v; } }
  $cv = intval($wf['currentVersion'] ?? 0);
  if ($cv > 0) { foreach ($versions as $v){ if (intval($v['version'] ?? 0) === $cv) return $v; } }
  return $versions[0] ?? null;
}
function wf_get_step($wf, $verNum, $idx){
  $ver = wf_pick_version($wf, $verNum); if (!$ver) return null;
  $steps = $ver['steps'] ?? [];
  foreach ($steps as $s){ if (intval($s['idx'] ?? -1) === intval($idx)) return $s; }
  if (isset($steps[$idx])) return $steps[$idx];
  return null;
}
function meta_from_step($step){
  if (!$step) return [null,null,null];
  $fieldKey   = $step['key']   ?? ($step['name'] ?? ($step['id'] ?? null));
  $fieldLabel = $step['label'] ?? ($step['title'] ?? ($step['name'] ?? null));
  $prompt = $step['prompt'] ?? ($step['question'] ?? null);
  if (!$prompt && isset($step['config']['prompt']) && is_string($step['config']['prompt'])) $prompt = $step['config']['prompt'];
  if (!$prompt) $prompt = $fieldLabel;
  return [$fieldKey, $fieldLabel, $prompt];
}
function seq_item_label_from_step($step, $i){
  if (!$step) return [null,null];
  $pools = [];
  if (isset($step['items']) && is_array($step['items'])) $pools[] = $step['items'];
  if (isset($step['sequence']) && is_array($step['sequence'])) $pools[] = $step['sequence'];
  if (isset($step['options']['items']) && is_array($step['options']['items'])) $pools[] = $step['options']['items'];
  if (isset($step['config']['steps']) && is_array($step['config']['steps'])) $pools[] = $step['config']['steps'];
  foreach ($pools as $arr) {
    if (isset($arr[$i]) && is_array($arr[$i])) {
      $it = $arr[$i];
      $id = $it['id'] ?? ($it['key'] ?? null);
      $label = $it['label'] ?? ($it['title'] ?? ($it['name'] ?? ($it['text'] ?? null)));
      return [$id, $label];
    }
  }
  return [null, null];
}

/* ------------------------------------------------ */

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = $_GET['action'] ?? $_POST['action'] ?? '';

// ---------- GET ----------
if ($method === 'GET') {

  if ($action === 'list_workflows') {
    $all = read_json($WF_JSON);
    $out = [];
    foreach ($all as $wf) {
      $out[] = [
        'key' => $wf['key'] ?? '',
        'name' => $wf['name'] ?? ($wf['key'] ?? ''),
        'description' => $wf['description'] ?? ''
      ];
    }
    echo json_encode($out); exit;
  }

  if ($action === 'get_workflow') {
    $key = $_GET['key'] ?? '';
    $reqVer = isset($_GET['version']) ? intval($_GET['version']) : 0;

    $all = read_json($WF_JSON);
    foreach ($all as $wf) {
      if (($wf['key'] ?? '') !== $key) continue;

      $name = $wf['name'] ?? ($wf['key'] ?? '');
      $versions = $wf['versions'] ?? [];
      $currentVersion = intval($wf['currentVersion'] ?? 0);

      if ($currentVersion <= 0 && count($versions)) {
        $maxPub = 0; $maxAny = 0;
        foreach ($versions as $v) {
          $vv = intval($v['version'] ?? 0);
          if (($v['status'] ?? '') === 'published' && $vv > $maxPub) $maxPub = $vv;
          if ($vv > $maxAny) $maxAny = $vv;
        }
        $currentVersion = $maxPub ?: $maxAny;
      }

      $result = [
        'key' => $wf['key'],
        'name' => $name,
        'description' => $wf['description'] ?? '',
        'currentVersion' => $currentVersion,
        'versions' => $versions
      ];

      if ($reqVer > 0) {
        $found = null;
        foreach ($versions as $v){ if (intval($v['version'] ?? 0) === $reqVer){ $found = $v; break; } }
        if ($found) {
          $result['version'] = $reqVer;
          $result['workflow'] = $found;
        }
      }

      echo json_encode($result); exit;
    }
    http_response_code(404); echo json_encode(['error'=>'workflow not found']); exit;
  }

  if ($action === 'list_for_asset') {
    $assetClass = $_GET['assetClass'] ?? '';
    $all = read_json($WF_JSON);
    $out = [];
    foreach ($all as $wf){
      $cv = intval($wf['currentVersion'] ?? 0);
      $ver = null;
      foreach (($wf['versions'] ?? []) as $v){
        if (intval($v['version'] ?? 0) === $cv){ $ver = $v; break; }
      }
      if (!$ver || ($ver['status'] ?? '') !== 'published') continue;
      $assign = $ver['assignToClasses'] ?? [];
      if ($assign && $assetClass && !in_array($assetClass, $assign)) continue;
      $out[] = [
        'key'=>$wf['key'], 'name'=>$wf['name'] ?? $wf['key'], 'version'=>$cv,
        'description'=>$wf['description'] ?? '', 'assignToClasses'=>$assign
      ];
    }
    echo json_encode($out); exit;
  }

  if ($action === 'list_results') {
    $assetId = $_GET['assetId'] ?? '';
    $all = read_json($INS_JSON);
    $out = [];
    foreach ($all as $r){
      if ($assetId && (($r['assetId'] ?? '') !== $assetId)) continue;
      $out[] = [
        'id' => $r['id'] ?? '',
        'workflowKey' => $r['workflowKey'] ?? '',
        'workflowVersion' => intval($r['version'] ?? 0),
        'assetId' => $r['assetId'] ?? '',
        'status' => $r['status'] ?? '',
        'startedBy' => $r['startedBy'] ?? '',
        'startedAt' => $r['startedAt'] ?? '',
        'submittedBy' => $r['submittedBy'] ?? ($r['startedBy'] ?? ''),
        'submittedAt' => $r['submittedAt'] ?? ($r['startedAt'] ?? ''),
        'responsesCount' => is_array($r['responses'] ?? null) ? count($r['responses']) : 0,
        'attachmentsCount' => is_array($r['attachments'] ?? null) ? count($r['attachments']) : 0
      ];
    }
    usort($out, function($a,$b){
      $ta = strtotime($a['submittedAt'] ?: $a['startedAt']);
      $tb = strtotime($b['submittedAt'] ?: $b['startedAt']);
      return $tb <=> $ta;
    });
    echo json_encode($out); exit;
  }

  if ($action === 'get_execution') {
    $id = $_GET['id'] ?? '';
    $all = read_json($INS_JSON);
    foreach ($all as $r){ if (($r['id'] ?? '') === $id){ echo json_encode($r); exit; } }
    http_response_code(404); echo json_encode(['error'=>'not found']); exit;
  }

  http_response_code(400); echo json_encode(['error'=>'unknown GET action']); exit;
}

// ---------- POST ----------
if ($method === 'POST') {
  $raw = file_get_contents('php://input');
  $data = json_decode($raw ?: "{}", true) ?: [];
  $action = $_GET['action'] ?? ($data['action'] ?? '');

  // Upsert workflow version
  if ($action === 'upsert_workflow') {
    $key = $data['key'] ?? '';
    $name = $data['name'] ?? ($key ?: '');
    $version = max(1, intval($data['version'] ?? 1));
    $status = $data['status'] ?? 'draft';
    $steps = $data['steps'] ?? [];
    $assign = $data['assignToClasses'] ?? [];

    $all = read_json($WF_JSON);
    $foundIdx = -1;
    for ($i=0; $i<count($all); $i++){
      if (($all[$i]['key'] ?? '') === $key){ $foundIdx = $i; break; }
    }
    if ($foundIdx === -1){
      $wf = [
        'key'=>$key,'name'=>$name,'description'=>$data['description'] ?? '',
        'versions'=>[['version'=>$version,'status'=>$status,'steps'=>$steps,'assignToClasses'=>$assign]],
        'currentVersion'=> ($status==='published' ? $version : 0)
      ];
      $all[] = $wf;
    } else {
      $wf =& $all[$foundIdx];
      $wf['name'] = $name;
      if (!isset($wf['versions']) || !is_array($wf['versions'])) $wf['versions'] = [];
      $replaced = false;
      for ($j=0; $j<count($wf['versions']); $j++){
        if (intval($wf['versions'][$j]['version'] ?? 0) === $version){
          $wf['versions'][$j] = ['version'=>$version,'status'=>$status,'steps'=>$steps,'assignToClasses'=>$assign];
          $replaced = true; break;
        }
      }
      if (!$replaced){
        $wf['versions'][] = ['version'=>$version,'status'=>$status,'steps'=>$steps,'assignToClasses'=>$assign];
      }
      if ($status === 'published'){
        $wf['currentVersion'] = $version;
      } elseif (!isset($wf['currentVersion'])) {
        $wf['currentVersion'] = 0;
      }
    }

    $res = write_json_atomic($WF_JSON, $all);
    if ($res !== true){ http_response_code(500); echo json_encode(['error'=>'write failed','detail'=>$res]); exit; }
    echo json_encode(['ok'=>true]); exit;
  }

  // --------- CREATE (or RESUME) EXECUTION  ---------
  // Body: { assetId, assetClass, workflowKey, startedBy?, executionId? }
  // Returns: { execution: {...} }
  // Behavior:
  //   • If executionId provided and exists + in_progress => return it (no new record).
  //   • Else find latest in_progress for {assetId, workflowKey} => return it (no new record).
  //   • Else create a new INSP-xxxx entry.
  if ($action === 'create_execution') {
    $assetId = $data['assetId'] ?? '';
    $assetClass = $data['assetClass'] ?? '';
    $workflowKey = $data['workflowKey'] ?? '';
    $startedBy = $data['startedBy'] ?? 'user';
    $hintExecId = $data['executionId'] ?? ($data['id'] ?? '');

    if (!$assetId || !$workflowKey){ http_response_code(400); echo json_encode(['error'=>'assetId and workflowKey required']); exit; }

    $list = read_json($INS_JSON);

    // 1) If explicit executionId was sent, prefer it if it exists and is in_progress
    if ($hintExecId) {
      for ($i=0; $i<count($list); $i++){
        $r = $list[$i];
        if (($r['id'] ?? '') === $hintExecId && ($r['status'] ?? '') === 'in_progress') {
          echo json_encode(['execution'=>$r]); exit;
        }
      }
      // If it exists but not in_progress, we fall through to resume-or-create
    }

    // 2) Resume latest in_progress for same asset+workflow
    $bestIdx = -1; $bestTime = 0;
    for ($i=0; $i<count($list); $i++){
      $r = $list[$i];
      if (($r['assetId'] ?? '') !== $assetId) continue;
      if (($r['workflowKey'] ?? '') !== $workflowKey) continue;
      if (($r['status'] ?? '') !== 'in_progress') continue;
      $t = strtotime($r['startedAt'] ?? 'now');
      if ($t > $bestTime){ $bestTime = $t; $bestIdx = $i; }
    }
    if ($bestIdx >= 0) {
      echo json_encode(['execution'=>$list[$bestIdx]]); exit;
    }

    // 3) No existing in_progress — create a new one
    // Determine current workflow version
    $wfs = read_json($WF_JSON);
    $wf = null; $cv=0;
    foreach ($wfs as $w){ if (($w['key'] ?? '') === $workflowKey){ $wf = $w; break; } }
    if ($wf){
      $cv = intval($wf['currentVersion'] ?? 0);
      if ($cv <= 0 && !empty($wf['versions'])){
        $cv = intval($wf['versions'][0]['version'] ?? 1);
      }
    }

    $id = next_insp_id($SEQ_FILE, $INS_JSON);
    $now = date('c');
    $exec = [
      'id'=>$id,
      'workflowKey'=>$workflowKey,
      'version'=>$cv ?: 1,
      'assetId'=>$assetId,
      'status'=>'in_progress',
      'startedBy'=>$startedBy,
      'startedAt'=>$now,
      'responses'=>[],
      'attachments'=>[],
    ];
    $list[] = $exec;
    $res = write_json_atomic($INS_JSON, $list);
    if ($res !== true){ http_response_code(500); echo json_encode(['error'=>'write failed','detail'=>$res]); exit; }

    echo json_encode(['execution'=>$exec]); exit;
  }

  // Save a step response (preserves your meta enrichment)
  if ($action === 'save_step') {
    $id = $data['executionId'] ?? ($data['id'] ?? '');
    $idx = intval($data['idx'] ?? -1);
    $captured = $data['captured'] ?? null;
    $valid = $data['valid'] ?? null;

    if (!$id || $idx < 0){ http_response_code(400); echo json_encode(['error'=>'executionId and idx required']); exit; }

    $list = read_json($INS_JSON);
    $found = false;

    for ($i=0; $i<count($list); $i++){
      if (($list[$i]['id'] ?? '') !== $id) continue;

      $wf = wf_find($list[$i]['workflowKey'] ?? '');
      $step = wf_get_step($wf, intval($list[$i]['version'] ?? 0), $idx);
      list($fieldKey, $fieldLabel, $prompt) = meta_from_step($step);

      if (is_array($captured) && isset($captured['sequence']) && is_array($captured['sequence'])) {
        foreach ($captured['sequence'] as $q => $row) {
          $choiceIdx = intval($row['idx'] ?? -1);
          if ($choiceIdx >= 0) {
            list($cid, $clabel) = seq_item_label_from_step($step, $choiceIdx);
            if ($cid !== null)   $captured['sequence'][$q]['id'] = $cid;
            if ($clabel !== null)$captured['sequence'][$q]['label'] = $clabel;
          }
        }
      }

      if (!isset($list[$i]['responses']) || !is_array($list[$i]['responses'])) $list[$i]['responses'] = [];

      $repl = false;
      for ($k=0; $k<count($list[$i]['responses']); $k++){
        if (intval($list[$i]['responses'][$k]['idx'] ?? -1) === $idx){
          $list[$i]['responses'][$k] = [
            'idx'        => $idx,
            'fieldKey'   => $fieldKey,
            'fieldLabel' => $fieldLabel,
            'prompt'     => $prompt,
            'captured'   => $captured,
            'valid'      => $valid,
            'capturedAt' => date('c')
          ];
          $repl = true; break;
        }
      }
      if (!$repl){
        $list[$i]['responses'][] = [
          'idx'        => $idx,
          'fieldKey'   => $fieldKey,
          'fieldLabel' => $fieldLabel,
          'prompt'     => $prompt,
          'captured'   => $captured,
          'valid'      => $valid,
          'capturedAt' => date('c')
        ];
      }

      $found = true; break;
    }

    if (!$found){ http_response_code(404); echo json_encode(['error'=>'execution not found']); exit; }

    $res = write_json_atomic($INS_JSON, $list);
    if ($res !== true){ http_response_code(500); echo json_encode(['error'=>'write failed','detail'=>$res]); exit; }
    echo json_encode(['ok'=>true]); exit;
  }

  // Submit execution (update in place)
  // Runner posts: { executionId } (supports legacy { id }); optional { assetId, workflowKey } are ignored here.
  if ($action === 'submit_execution') {
    $id = $data['executionId'] ?? ($data['id'] ?? '');
    if (!$id){ http_response_code(400); echo json_encode(['error'=>'executionId required']); exit; }

    $list = read_json($INS_JSON);
    $found = false;
    for ($i=0; $i<count($list); $i++){
      if (($list[$i]['id'] ?? '') === $id){
        $list[$i]['status'] = 'submitted';
        $list[$i]['submittedBy'] = $data['submittedBy'] ?? ($list[$i]['startedBy'] ?? 'user');
        $list[$i]['submittedAt'] = date('c');
        $found = true; break;
      }
    }
    if (!$found){ http_response_code(404); echo json_encode(['error'=>'execution not found']); exit; }

    $res = write_json_atomic($INS_JSON, $list);
    if ($res !== true){ http_response_code(500); echo json_encode(['error'=>'write failed','detail'=>$res]); exit; }
    echo json_encode(['ok'=>true]); exit;
  }

  http_response_code(400); echo json_encode(['error'=>'unknown POST action']); exit;
}

http_response_code(405); echo json_encode(['error'=>'method not allowed']);
