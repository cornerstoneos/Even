// Even OS site fee stack: find the county, city and water/sewer provider from an address.
// Runs in the browser only. The address goes to the U.S. Census geocoder and the county's own
// public map service (GET requests, no keys); Even's servers never see it and nothing is stored.
// Pure helpers (normalize/matchCity/mapUtilities) are exported for Node tests.
(function (root) {
  const COUNTY_FIPS = { '12011': 'broward', '12086': 'miami-dade', '12099': 'palm-beach' };
  // Public layers checked 2026-12-12 (point query, no key, CORS open).
  const LAYERS = {
    broward: {
      city: { url: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/Municipality_Boundaries_with_BMSD/FeatureServer/0', field: 'CITYNAME', src: 'Broward County GIS, municipal boundaries' },
      utility: [{ url: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/WaterandSewer/FeatureServer/0', field: 'UTL_NAME', src: 'Broward County GIS, water and sewer service areas' }],
      info: [
        { url: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/BCPA_Parcels/FeatureServer/53', field: 'FOLIO', label: 'Parcel folio' },
        { url: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/FEMAFloodZones2024/FeatureServer/0', field: 'FLD_ZONE', label: 'FEMA flood zone (2024)' },
        { url: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/DrainageBasins/FeatureServer/0', field: 'BASIN', label: 'Drainage basin' },
      ],
    },
    'miami-dade': {
      city: { url: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/Municipalitypoly_gdb/FeatureServer/0', field: 'NAME', src: 'Miami-Dade County GIS, municipalities' },
      utility: [
        { url: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/WaterServiceArea_gdb/FeatureServer/0', field: 'UTILITYNAME', src: 'Miami-Dade County GIS, water service areas' },
        { url: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/SewerServiceArea_gdb/FeatureServer/0', field: 'UTILITYNAME', src: 'Miami-Dade County GIS, sewer service areas' },
      ],
      info: [{ url: 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/FireRescueImpactFeeDistrict_gdb/FeatureServer/0', field: 'ID', label: 'Fire Rescue impact fee district' }],
    },
    'palm-beach': {
      city: { url: 'https://maps.co.palm-beach.fl.us/arcgis/rest/services/PZB/Municipalities/MapServer/0', field: 'MUNINAME', src: 'Palm Beach County PZB, municipalities' },
      utility: [], // PBCWUD service-area map is not public: provider stays a manual pick.
      info: [{ url: 'https://maps.co.palm-beach.fl.us/arcgis/rest/services/OpenData/Planning_Open_Data/MapServer/14', field: 'FNAME', extra: 'FZONE', label: 'Impact fee zones', all: true }],
    },
  };
  // County map codes -> the utility names our fee rules use.
  const UTILITY_MAP = {
    broward: { 'BC Water & Wastewater': 'Broward County Water & Wastewater (WWS)' },
    'miami-dade': { MDWS: 'Miami-Dade Water & Sewer (WASD)', HOMSTD: 'Homestead Public Services utilities' },
    'palm-beach': {},
  };
  const UNINC = /^(bmsd\b|unincorporated|palm beach county$|tribal land)/i;

  const normalize = s => String(s || '').toLowerCase().replace(/^(the\s+)?(city|town|village)\s+of\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // Returns {city:'' (unincorporated) | rule city name | '__other', found:'<name on the county map>'}
  function matchCity(gisName, ruleCities) {
    const found = String(gisName || '').trim();
    if (!found || UNINC.test(found)) return { city: '', found: found || 'Unincorporated' };
    const n = normalize(found), hit = (ruleCities || []).find(c => normalize(c) === n);
    return { city: hit || '__other', found };
  }
  function mapUtilities(county, codes) {
    const m = UTILITY_MAP[county] || {};
    return [...new Set((codes || []).map(c => m[c]).filter(Boolean))];
  }

  // ---- browser only below ----
  function jsonp(url, ms) {
    return new Promise((ok, bad) => {
      const cb = '__evenGeo' + Date.now() + Math.floor(Math.random() * 1e6), s = document.createElement('script');
      const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
      const t = setTimeout(() => { done(); bad(new Error('timeout')); }, ms || 15000);
      window[cb] = d => { done(); ok(d); };
      s.onerror = () => { done(); bad(new Error('network')); };
      s.src = url + '&format=jsonp&callback=' + cb;
      document.head.appendChild(s);
    });
  }
  async function geocode(address) {
    const u = 'https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?benchmark=Public_AR_Current&vintage=Current_Current&layers=82&address=' + encodeURIComponent(address);
    const d = await jsonp(u);
    const m = (((d || {}).result || {}).addressMatches || [])[0];
    if (!m) return null;
    const c = ((m.geographies || {}).Counties || [])[0] || {};
    return { x: m.coordinates.x, y: m.coordinates.y, matched: m.matchedAddress, county: COUNTY_FIPS[c.GEOID] || null, countyName: c.BASENAME || c.NAME || '' };
  }
  async function pointQuery(layerUrl, x, y) {
    const q = new URLSearchParams({ geometry: x + ',' + y, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'false', f: 'json' });
    const r = await fetch(layerUrl + '/query?' + q, { signal: AbortSignal.timeout(15000) });
    const d = await r.json();
    if (d.error) throw new Error(d.error.message || 'map error');
    return (d.features || []).map(f => f.attributes);
  }
  async function lookup(address, rules, citiesFor, deps) {
    const geo = (deps && deps.geocode) || geocode, pq = (deps && deps.pointQuery) || pointQuery;
    const g = await geo(address);
    if (!g) return { error: 'The Census geocoder could not find that address. Check the spelling, add the city and ZIP, or pick the county and city yourself.' };
    if (!g.county) return { geo: g, error: `That address is in ${g.countyName || 'another'} County. This page covers Broward, Miami-Dade and Palm Beach.` };
    const L = LAYERS[g.county], out = { geo: g, county: g.county, info: [], sources: [L.city.src, 'U.S. Census Bureau geocoder'], warnings: [] };
    try {
      const cityRow = (await pq(L.city.url, g.x, g.y))[0];
      Object.assign(out, matchCity(cityRow && cityRow[L.city.field], citiesFor(rules, g.county)));
    } catch (e) { out.warnings.push('City map did not answer: pick the city yourself.'); out.city = null; }
    const codes = [];
    for (const u of L.utility) {
      try { (await pq(u.url, g.x, g.y)).forEach(a => a[u.field] && codes.push(a[u.field])); out.sources.push(u.src); }
      catch (e) { out.warnings.push('Utility map did not answer: check the provider yourself.'); }
    }
    out.utilityCodes = [...new Set(codes)];
    out.utilities = mapUtilities(g.county, codes);
    for (const i of L.info) {
      try {
        const rows = await pq(i.url, g.x, g.y);
        const vals = rows.map(a => a[i.field] + (i.extra && a[i.extra] != null ? ' ' + a[i.extra] : '')).filter(v => v && v !== 'undefined');
        if (vals.length) out.info.push({ label: i.label, value: (i.all ? vals : vals.slice(0, 1)).join(', ') });
      } catch (e) { /* info only */ }
    }
    return out;
  }

  const api = { COUNTY_FIPS, LAYERS, UTILITY_MAP, normalize, matchCity, mapUtilities, geocode, pointQuery, lookup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteLookup = api;
})(this);
