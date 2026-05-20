<?php
// api/config.mail.php
// Public-safe config: SMTP values come from environment variables.
// MAIL_ENABLED must be set to true/1/yes to send email.
$enabled = strtolower((string)(getenv('MAIL_ENABLED') ?: 'false'));
return [
  'enabled'   => in_array($enabled, ['1', 'true', 'yes', 'on'], true),
  'host'      => getenv('SMTP_HOST') ?: 'smtp.example.com',
  'port'      => (int)(getenv('SMTP_PORT') ?: 465),
  'secure'    => getenv('SMTP_SECURE') ?: 'ssl',
  'username'  => getenv('SMTP_USER') ?: '',
  'password'  => getenv('SMTP_PASS') ?: '',
  'fromEmail' => getenv('MAIL_FROM_EMAIL') ?: 'noreply@example.com',
  'fromName'  => getenv('MAIL_FROM_NAME') ?: 'ReliaPro',
  'baseUrl'   => rtrim(getenv('BASE_URL') ?: 'http://localhost/reliapro', '/'),
];
