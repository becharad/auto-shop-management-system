<?php
// ==== ReliaPro PHP Config ====
// Set your production base URL in the BASE_URL environment variable.
$BASE_URL = getenv('BASE_URL') ?: 'http://localhost/reliapro/';

// Paths
$APP_ROOT = __DIR__;
$DATA_DIR = $APP_ROOT . '/data';
$UPLOAD_DIR = $APP_ROOT . '/uploads';

// Ensure folders exist
if (!is_dir($DATA_DIR)) { mkdir($DATA_DIR, 0775, true); }
if (!is_dir($UPLOAD_DIR)) { mkdir($UPLOAD_DIR, 0775, true); }
?>
