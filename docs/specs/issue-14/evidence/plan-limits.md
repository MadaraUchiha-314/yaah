# T7 — Workers plan limits

## Size

`npx wrangler deploy --dry-run --outdir dist/worker-dry` at commit 37af172:

```
Total Upload: 4354.26 KiB / gzip: 766.48 KiB
```

| Limit | Compressed size allowed | This Worker | Fits |
|-------|------------------------|-------------|------|
| Workers Free | 3 MB | 766 KiB | yes |
| Workers Paid | 10 MB | 766 KiB | yes |

## CPU time

_Pending:_ measured on the T11 deploy, from Workers Logs, by the operator (asked on #14).
