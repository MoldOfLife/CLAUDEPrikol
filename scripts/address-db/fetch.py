"""
The site's address database, step 1 of 3: the open data of Overture Maps (https://overturemaps.org), only the US part.

  pip install duckdb
  python3 fetch.py <folder> <release, like 2026-12-16.0>   ->  places.parquet, addrs.parquet, towns.parquet (about 3 GB, half an hour)

  places   business listings   CDLA-Permissive-2.0, Apache-2.0, CC0
  addrs    points of the address offices   National Address Database and state / county data, see address-credits.txt
  towns    towns with their centres        OpenStreetMap, ODbL
Terms: https://docs.overturemaps.org/attribution/ (look again at every new release)
"""
import os, sys, time
import duckdb

W, REL = os.path.abspath(sys.argv[1]), sys.argv[2]
os.makedirs(W, exist_ok=True); os.chdir(W)
c = duckdb.connect()
c.execute("install httpfs; load httpfs; set s3_region='us-west-2'; set threads=32; set enable_progress_bar=false; set http_timeout=120; set http_retries=8; set preserve_insertion_order=false")
S3 = f"s3://overturemaps-us-west-2/release/{REL}/theme="
BOX = 'bbox.xmin between -125 and -66.5 and bbox.ymin between 24.4 and 49.5'
AT = 'bbox.xmin::float8 as lon, bbox.ymin::float8 as lat, sources[1].dataset as src'
JOBS = {
    'towns': f"""select names.primary as name, region as st, class, population as pop, {AT} from read_parquet('{S3}divisions/type=division/*.parquet')
      where country='US' and subtype='locality' and {BOX}""",
    'places': f"""select names.primary as name, taxonomy.primary as cat, basic_category as bcat, operating_status as op, round(confidence,2)::float as conf,
      addresses[1].freeform as addr, addresses[1].locality as city, addresses[1].region as st, addresses[1].postcode as zip, {AT}
      from read_parquet('{S3}places/type=place/*.parquet') where {BOX} and addresses[1].country='US' and addresses[1].freeform is not null""",
    'addrs': f"""select number, street, postcode as zip, postal_city as pcity, address_levels as lv, {AT}
      from read_parquet('{S3}addresses/type=address/*.parquet') where country='US' and {BOX} and number is not null and street is not null""",
}
for name, q in JOBS.items():
    if os.path.exists(f'{name}.parquet'): continue
    t = time.time()
    c.execute(f"copy ({q}) to '{name}.part' (format parquet, compression zstd)"); os.rename(f'{name}.part', f'{name}.parquet')
    print(name, c.execute(f"select count(*) from '{name}.parquet'").fetchone()[0], round(time.time() - t), 's', flush=True)
