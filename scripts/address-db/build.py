"""
The site's address database, step 2 of 3: business listings meet the points of the address offices.

  python3 build.py <folder of fetch.py>   ->  <folder>/rows.tsv, <folder>/zipcity.tsv, <folder>/towns.tsv

An address gets into the database when a business is listed there, or when it stands on a street with warehouses, plants or
carriers. Where the address office has a point for it, that point is taken; else the listing's own (marked, less exact);
an address whose listings lie far apart is left out: the live services find it.
"""
import os, subprocess, sys, time
import duckdb

W = os.path.abspath(sys.argv[1]); HERE = os.path.dirname(os.path.abspath(__file__)); t0 = time.time()
c = duckdb.connect(os.path.join(W, 'work.db'))
c.execute("set threads=10; set memory_limit='14GB'; set preserve_insertion_order=false; set enable_progress_bar=false")
def say(*a): print(round(time.time() - t0), 's', *a, flush=True)
def one(q): return c.execute(q).fetchone()

STATES = "('AL','AZ','AR','CA','CO','CT','DE','DC','FL','GA','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY')"
# not freight although the word is there: self storage stays (trucks deliver there too), food trucks go
FREIGHT = "regexp_matches(coalesce(cat,''), 'warehous|freight|logistic|distribut|manufactur|industr|wholesal|truck|shipping|storage|factory|plant|mill|packag|cargo|transport|supplier|steel|metal|chemical|lumber|building_suppl|food_.*(process|produc)|bottl|recycl|farm_equip|auto_parts|import|export')"
# where no truck goes with a load; an address stays when any other kind of business is listed there too
NO_TRUCKS = "coalesce(bcat,'') in ('financial_service','real_estate_service','personal_or_beauty_service','health_care','specialized_health_care','wellness_service','diagnostics_imaging_or_lab_service','attorney_or_law_firm','legal_service','dental_clinic','behavioral_or_mental_health_clinic','complementary_and_alternative_medicine','technical_service','animal_or_pet_service','atm','event_or_party_service','media_service','design_service','social_or_community_service','civic_organization','family_service','medical_service','primary_care_or_general_clinic','physical_medicine_and_rehabilitation','outpatient_care_facility','surgery','vision_or_eye_care_clinic','reproductive_perinatal_and_womens_care','pediatric_clinic','christian_place_of_worship','religious_organization','park','historic_site','home_service','travel_service','preschool','specialty_school','tutoring_service','private_lodging','apartment','housing_or_property_service','condominium','bed_and_breakfast','taxi_or_ride_share_service','lake','river','geographic_entities','sport_league','youth_organization','recreational_trail_or_path','beach','playground','sport_court','monument','social_club','mountain','food_truck_stand','art_gallery','dog_park','bridge','political_organization','labor_union')"
NUM = r'^\s*(\d{1,6}[A-Za-z]?(?:-\d{1,5})?)\s+(.+?)\s*$'

if not one("select count(*) from information_schema.tables where table_name='off0'")[0]:
    c.execute(f"""create or replace table biz0 as select upper(regexp_extract(addr, '{NUM}', 1)) n, regexp_replace(regexp_extract(addr, '{NUM}', 2), '[\\t\\r\\n]+', ' ', 'g') raw,
      trim(city) city, upper(right(trim(st), 2)) st, left(regexp_extract(zip, '\\d{{5}}'), 5) zip, lon, lat, conf, cat, bcat from '{W}/places.parquet' where regexp_matches(addr, '{NUM}') and coalesce(op, 'open') not like '%closed%' and ({FREIGHT} or (src <> 'BrightQuery' and not {NO_TRUCKS}))""")
    c.execute(f"delete from biz0 where st is null or st not in {STATES}")
    say('listings with a house number', one('select count(*) from biz0'))
    c.execute(f"""create or replace table off0 as select upper(trim(number)) n, regexp_replace(street, '[\\t\\r\\n]+', ' ', 'g') raw, trim(pcity) city, upper(right(trim(lv[1].value), 2)) st, left(regexp_extract(zip, '\\d{{5}}'), 5) zip, lon, lat, src
      from '{W}/addrs.parquet' where regexp_matches(number, '^\\s*\\d{{1,6}}[A-Za-z]?(-\\d{{1,5}})?\\s*$')""")
    c.execute(f"delete from off0 where st is null or st not in {STATES}")
    # their licences can be taken back at any time (Overture's attribution page): not for us
    c.execute("delete from off0 where st='MI' and regexp_matches(src, '(?i)allegan|kent|muskegon')")
    say('office points', one('select count(*) from off0'))

# street names, read by the site's own code
c.execute(f"copy (select distinct raw from (select raw from biz0 union all select raw from off0) where length(raw) between 2 and 90) to '{W}/raw.txt' (format csv, header false, quote '', escape '', delimiter '\\t')")
parts = 8
subprocess.run(f"cd '{W}' && rm -f raw.p.* names.p.* && split -n r/{parts} raw.txt raw.p. 2>/dev/null || split -l $(( $(wc -l < raw.txt) / {parts} + 1 )) raw.txt raw.p.", shell=True, check=True)
files = sorted(f for f in os.listdir(W) if f.startswith('raw.p.'))
ps = [subprocess.Popen(['node', os.path.join(HERE, 'names.mjs')], stdin=open(f'{W}/{f}'), stdout=open(f'{W}/names.p.{i}', 'w')) for i, f in enumerate(files)]
assert all(p.wait() == 0 for p in ps)
c.execute(f"create or replace table names as select distinct on (raw) * from read_csv('{W}/names.p.*', delim='\\t', header=false, quote='', escape='', columns={{'raw':'varchar','disp':'varchar','dir':'varchar','key':'varchar','f1':'varchar'}}, null_padding=true)")
c.execute("update names set dir='' where dir is null")
say('street names', one('select count(*) from names'))

c.execute(f"""create or replace table biz as select n, key, dir, any_value(f1) f1, zip, st, mode(city) city, mode(disp) disp, median(lon) lon, median(lat) lat, max(conf) conf, count(*) k, max(lat)-min(lat)+max(lon)-min(lon) wide, bool_or({FREIGHT}) freight
  from biz0 join names using(raw) where zip is not null and zip<>'' group by n, key, dir, zip, st""")
say('business addresses', one('select count(*), sum(freight::int) from biz'))

# only what may be needed: the number and name of a listing, or a street with freight on it (125 million points are too many to sort)
c.execute("create or replace table fst as select key, zip, st, count(*) k from biz where freight group by key, zip, st")
c.execute("""create or replace table off1 as select o.n, m.key, m.dir, m.f1, m.disp, o.zip, o.st, o.city, o.lon, o.lat from off0 o join names m using(raw)
  where (o.n, m.key, o.st) in (select n, key, st from biz) or (m.key, o.zip, o.st) in (select key, zip, st from fst)""")
say('office points that matter', one('select count(*) from off1'))
c.execute("""create or replace table off as select n, key, dir, any_value(f1) f1, coalesce(zip,'') zip, st, mode(city) city, mode(disp) disp, median(lon) lon, median(lat) lat, count(*) k, max(lat)-min(lat) sy, max(lon)-min(lon) sx
  from off1 group by n, key, dir, coalesce(zip,''), st""")
say('office addresses', one('select count(*) from off'))
# the shown point is a real one: the office's own point nearest to the middle of all its points (suites, docks)
c.execute("""create or replace table best as select o.n, o.key, o.dir, coalesce(o0.zip,'') zip, o.st, arg_min(o0.lon, abs(o0.lon-o.lon)+abs(o0.lat-o.lat)) lon, arg_min(o0.lat, abs(o0.lon-o.lon)+abs(o0.lat-o.lat)) lat
  from off o join off1 o0 on o.n=o0.n and o.key=o0.key and o.dir=o0.dir and o.st=o0.st and o.zip=coalesce(o0.zip,'') where o.k > 1 group by 1,2,3,4,5""")
c.execute("update off set lon=best.lon, lat=best.lat from best where off.n=best.n and off.key=best.key and off.dir=best.dir and off.zip=best.zip and off.st=best.st")
say('points settled')

APART = 'greatest(o.sy, o.sx*0.8) > 0.0027' # about 300 m
# 1. a listing and its office point: same number, name, state, and the same ZIP or a place close by
c.execute("""create or replace table hit as select b.n, b.key, b.dir, b.zip, b.st, arg_min(o.rowid, case when o.zip=b.zip then 0 else 1 end + case when o.dir=b.dir then 0 else 0.5 end + least(abs(o.lat-b.lat)+abs(o.lon-b.lon), 0.4)) oid
  from biz b join off o on o.n=b.n and o.key=b.key and o.st=b.st and (o.dir=b.dir or o.dir='' or b.dir='') and (o.zip=b.zip or (abs(o.lat-b.lat)<0.02 and abs(o.lon-b.lon)<0.025)) group by b.n, b.key, b.dir, b.zip, b.st""")
say('listings with an office point', one('select count(*) from hit'))
# 2. every office address of a business street: one in 20 is freight, or one in 3 is a business. The new warehouse without
#    a listing stands there; "Main St" with its thousand homes is left to the live services
c.execute("""create or replace table street as with s as (select o.key, o.zip, o.st, any_value(f.k)/count(*) freight, count(h.oid)/count(*) business
    from off o join fst f on f.key=o.key and f.zip=o.zip and f.st=o.st left join (select distinct oid from hit) h on h.oid=o.rowid group by all)
  select o.rowid oid from off o join s using (key, zip, st) where s.freight >= 0.05 or s.business >= 0.3""")
say('office addresses on business streets', one('select count(*) from street'))
# the office knows one address in two places (two towns of one ZIP, a wrong ZIP): the business stands at the one next to its listing
c.execute(f"""create or replace table place as select h.oid, b.rowid bid, arg_min(o0.lon, abs(o0.lon-b.lon)+abs(o0.lat-b.lat)) lon, arg_min(o0.lat, abs(o0.lon-b.lon)+abs(o0.lat-b.lat)) lat
  from hit h join off o on o.rowid=h.oid join biz b on b.n=h.n and b.key=h.key and b.dir=h.dir and b.zip=h.zip and b.st=h.st
  join off1 o0 on o.n=o0.n and o.key=o0.key and o.dir=o0.dir and o.st=o0.st and o.zip=coalesce(o0.zip,'') where {APART} group by 1, 2""")
say('addresses in several places with a listing', one('select count(*) from place'))
c.execute(f"""create or replace table rows as
  select o.n, case when starts_with(lower(b.disp), lower(o.disp) || ' ') then b.disp else o.disp end disp, o.dir, o.key, o.f1, case when o.zip='' then b.zip else o.zip end zip, o.st, coalesce(b.city, o.city) city, coalesce(p.lon, o.lon) lon, coalesce(p.lat, o.lat) lat, true official, b.freight, b.conf, b.wide,
      abs(coalesce(p.lat, o.lat)-b.lat)*111320 dy, abs(coalesce(p.lon, o.lon)-b.lon)*111320*cos(radians(o.lat)) dx, false two
    from hit h join off o on o.rowid=h.oid join biz b on b.n=h.n and b.key=h.key and b.dir=h.dir and b.zip=h.zip and b.st=h.st left join place p on p.oid=h.oid and p.bid=b.rowid
  union all select o.n, o.disp, o.dir, o.key, o.f1, o.zip, o.st, o.city, o.lon, o.lat, true, true, null, null, null, null, {APART} from off o join street s on s.oid=o.rowid anti join hit h on h.oid=o.rowid where o.zip<>''
  union all select b.n, b.disp, b.dir, b.key, b.f1, b.zip, b.st, b.city, b.lon, b.lat, false, b.freight, b.conf, b.wide, null, null, false from biz b anti join hit h on b.n=h.n and b.key=h.key and b.dir=h.dir and b.zip=h.zip and b.st=h.st""")
say('rows', c.execute('select official, freight, count(*) from rows group by 1,2 order by 1,2').fetchall())

# a listing far from everything else in its ZIP is misplaced
c.execute("create or replace table mid as select zip, median(lat) la, median(lon) lo from rows group by zip")
c.execute("delete from rows using mid where rows.zip=mid.zip and not official and (abs(lat-la)>0.35 or abs(lon-lo)>0.45)")
# the office and the listing are far apart: by samples checked with the Census the office is right 9 times out of 10. Its point is
# kept, but not called certain: the site then asks the live services as well. The same for an address in two places
SURE = 'official and not two and coalesce(sqrt(dx*dx+dy*dy) < 500, true)'
say('disputed', c.execute(f'select count(*) from rows where official and not ({SURE})').fetchone()[0])
# what goes to the site: everything a freight business may stand at, and any business seen well enough
c.execute(f"""copy (select n, disp, f1, zip, st, coalesce(city,''), round(lon,5), round(lat,5), ({SURE})::int from rows
  where length(zip)=5 and (official or ((freight or conf >= 0.6) and coalesce(wide, 0) < 0.008))
  qualify row_number() over (partition by n, key, dir, zip order by official desc, ({SURE}) desc, freight desc, conf desc nulls last) = 1) to '{W}/rows.tsv' (format csv, header false, delimiter '\t', quote '', escape '')""")
c.execute(f"""copy (select replace(name, '\t', ' '), upper(right(st, 2)), round(lat,4), round(lon,4), coalesce(pop, 0), coalesce(class, '') from '{W}/towns.parquet'
  where name is not null and upper(right(st, 2)) in {STATES} order by coalesce(pop, 0) desc, name) to '{W}/towns.tsv' (format csv, header false, delimiter '\t', quote '', escape '')""")
# how mail names the town of a ZIP: by the listings (offices often write a district or a county)
c.execute(f"""copy (select zip, st, city, count(*) k from biz0 where length(zip)=5 and city is not null and city not like '%\t%' group by all having count(*) > 0) to '{W}/zipcity.tsv' (format csv, header false, delimiter '\t', quote '', escape '')""")
say('written')
