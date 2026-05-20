<?php
require_once __DIR__ . "/../lib/helpers.php";
handle_options_cors();
send_json(["ok"=>true,"service"=>"ReliaPro PHP","time"=>date('c')],200);
