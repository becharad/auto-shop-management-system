<?php
require_once __DIR__ . "/../config.php";

function send_json($data, $status=200) {
    http_response_code($status);
    header("Content-Type: application/json; charset=utf-8");
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function get_json_input() {
    $raw = file_get_contents("php://input");
    if (!$raw) return null;
    $json = json_decode($raw, true);
    return $json ?: null;
}

function read_json_file($path, $default=[]) {
    if (!file_exists($path)) return $default;
    $fp = fopen($path, "r");
    if (!$fp) return $default;
    flock($fp, LOCK_SH);
    $content = stream_get_contents($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    $data = json_decode($content, true);
    return $data ?: $default;
}

function write_json_file($path, $data) {
    $tmp = $path . ".tmp";
    $fp = fopen($tmp, "w");
    if (!$fp) return false;
    if (!flock($fp, LOCK_EX)) { fclose($fp); return false; }
    fwrite($fp, json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
    fflush($fp);
    flock($fp, LOCK_UN);
    fclose($fp);
    rename($tmp, $path);
    return true;
}

function uuidv4() {
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

function require_method($allowed) {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if (is_array($allowed)) {
        if (!in_array($method, $allowed)) {
            header("Allow: ".implode(", ", $allowed));
            send_json(["error"=>"Method not allowed"], 405);
        }
    } else {
        if ($method !== $allowed) send_json(["error"=>"Method not allowed"], 405);
    }
}

function handle_options_cors() {
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') {
        header("Access-Control-Allow-Origin: *");
        header("Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS");
        header("Access-Control-Allow-Headers: Content-Type, Authorization");
        http_response_code(204);
        exit;
    }
}
?>
