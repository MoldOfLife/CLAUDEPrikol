# The site's own address database

Files under `apps/web/public/adb/<version>/`: US addresses where freight goes (business listings joined with the points of
the address offices) and US towns. The page reads them directly, see `apps/web/src/addrDb.ts`.

To refresh it (a few times a year is enough), on a computer with 20 GB free, Python 3 with `duckdb`, and Node 24+:

```bash
python3 scripts/address-db/fetch.py /tmp/adb 2026-12-16.0
```
```bash
python3 scripts/address-db/build.py /tmp/adb
```
```bash
node --max-old-space-size=12000 scripts/address-db/pack.mjs /tmp/adb 2612
```

The second argument of `pack.mjs` is the new version (year and month): browsers keep the files for a year, so other data
must have another folder name. Look at the terms again first: https://docs.overturemaps.org/attribution/ and update
`scripts/build-address-credits.mjs`.
