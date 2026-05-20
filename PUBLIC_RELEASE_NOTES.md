# Public release cleanup notes

This ZIP was sanitized before public sharing:

- Replaced hardcoded database credentials with environment-variable config.
- Replaced hardcoded SMTP credentials with environment-variable config and disabled mail by default.
- Replaced deploy tokens with `DEPLOY_TOKEN` environment-variable usage.
- Removed known default seeded owner password from source; deployment now uses `RELIA_DEFAULT_OWNER_PASSWORD` only if explicitly provided, otherwise generates a random value.
- Removed duplicate `copy`/`old` development files and obvious legacy scratch pages.
- Removed uploaded runtime assets from `public/uploads/`, `uploads/`, and `data/` while keeping `.gitkeep` placeholders.
- Replaced personal domain/email fallbacks with `example.com` placeholders.

Still recommended before publishing:

- Rotate any database, mailbox, or deploy credentials that were present in older copies.
- Review commit history if this is pushed to an existing Git repository; secrets can remain in history even after files are edited.
