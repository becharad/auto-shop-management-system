# ReliaPro (PHP / MySQL)

ReliaPro is a lightweight PHP/MySQL maintenance and auto-repair workflow app with customers, assets, work orders, inspections, agreements, labels, and user management.

## Public repo safety

This repository is sanitized for public learning/demo use. Do not commit production credentials, uploaded files, logs, or live customer data.

## Setup

1. Upload the project to your PHP hosting account or run it locally.
2. Create a MySQL database and user.
3. Set environment variables using your host's control panel, Apache/Nginx config, or local shell. Start from `.env.example`.
4. Visit `/api/health.php` to verify the PHP app responds.
5. Run the database deployer from the CLI when possible:

```bash
php tools/db_deploy_min.php --apply
```

If the users table is empty, the deployer creates a first owner user named `reliapro`. No default password is stored in the repo; the deployer returns a one-time generated password unless you set `RELIA_DEFAULT_OWNER_PASSWORD` before running it.

For browser-based deployment, set a strong `DEPLOY_TOKEN` environment variable first, then open:

```text
/tools/db_deploy_min.php?apply=1&token=YOUR_TOKEN
```

## Required environment variables

```text
BASE_URL=http://localhost/reliapro
DB_HOST=localhost
DB_NAME=reliapro
DB_USER=reliapro_user
DB_PASS=change-me
DB_CHARSET=utf8mb4
```

## Optional email variables

Email is disabled unless `MAIL_ENABLED=true`.

```text
MAIL_ENABLED=false
SMTP_HOST=smtp.example.com
SMTP_PORT=465
SMTP_SECURE=ssl
SMTP_USER=
SMTP_PASS=
MAIL_FROM_EMAIL=noreply@example.com
MAIL_FROM_NAME=ReliaPro
```

## Security notes before deploying your own copy

- Rotate any credentials that were ever committed to a repo or shared in a ZIP.
- Keep `/tools` protected or delete it after deployment.
- Do not commit files in `data/`, `uploads/`, or `public/uploads/`.
- Use HTTPS in production.
- Use a long random `DEPLOY_TOKEN` if browser deployment is enabled.

## Project layout

```text
api/          PHP API endpoints and config
public/       Static UI files
img/          Logo/assets
input_data/   Static option JSON
lib/          PDF/QR helper libraries
tools/        Database deployment and migration scripts
```
