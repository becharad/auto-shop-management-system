<?php
// Minimal QR "library" wrapper: uses GD if available, otherwise falls back to remote API image.
class QRcode {
    public static function png($data, $outfile=false, $level='L', $size=4, $margin=2){
        // If GD functions exist, try to use imagecreate to draw a placeholder with data text (not a real QR).
        if (function_exists('imagecreatetruecolor')){
            $w = max(100, $size*25);
            $h = $w;
            $im = imagecreatetruecolor($w, $h);
            $white = imagecolorallocate($im, 255,255,255);
            $black = imagecolorallocate($im, 0,0,0);
            imagefilledrectangle($im,0,0,$w,$h,$white);
            imagestring($im, 3, 5, 5, "QR placeholder", $black);
            imagestring($im, 2, 5, 20, substr($data,0,40), $black);
            if ($outfile){
                imagepng($im, $outfile);
            } else {
                header("Content-Type: image/png");
                imagepng($im);
            }
            imagedestroy($im);
            return;
        }
        // Fallback: fetch from goqr.me API
        $url = "https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=".urlencode($data);
        if ($outfile){
            file_put_contents($outfile, file_get_contents($url));
        } else {
            header("Content-Type: image/png");
            echo file_get_contents($url);
        }
    }
}
?>