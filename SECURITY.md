# Security policy

## Supported versions

Pi Dream is currently pre-1.0. Security fixes are provided for the latest published `0.1.x` release only. Users should upgrade to the latest available patch before reporting or reproducing an issue.

## Reporting a vulnerability

Report suspected vulnerabilities privately by emailing [i.am.barry.king@gmail.com](mailto:i.am.barry.king@gmail.com) with the subject `Pi Dream security report`. Do not open a public issue or include secrets, private repository content, or session transcripts in the initial report.

Include only the information needed to reproduce and assess the problem:

- the affected Pi Dream, Pi, Node.js, Git, and operating-system versions;
- the security boundary that was crossed or the data that was exposed;
- minimal reproduction steps using synthetic data;
- likely impact and any known mitigations.

You should receive an acknowledgement within three business days. The maintainer will validate the report, coordinate a fix and disclosure timeline, and credit reporters who want attribution. Please allow time for a patched release before public disclosure.

## Security-sensitive areas

Reports are especially useful for path traversal or symlink escapes, unsafe Git operations, permission weaknesses, secret leakage, untrusted transcript handling, candidate isolation failures, promotion or recovery corruption, and unexpected network or model activity.

General hardening suggestions that do not cross a security boundary can be filed as ordinary issues.
