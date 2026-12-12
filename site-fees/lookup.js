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
  // Parcel outlines (for state-road frontage) and FDOT TDA state roads (ArcGIS Online copy, CORS open; gis.fdot.gov blocks automated requests).
  const PARCELS = {
    broward: 'https://services.arcgis.com/JMAJrTsHNLrSsWf5/arcgis/rest/services/BCPA_Parcels/FeatureServer/53',
    'miami-dade': 'https://services.arcgis.com/8Pc9XBTAsYuxx9Ny/arcgis/rest/services/Parcelpoly_gdb/FeatureServer/0',
    'palm-beach': 'https://maps.co.palm-beach.fl.us/arcgis/rest/services/Parcels/Parcels/MapServer/0',
  };
  const STATE_ROADS = { url: 'https://services1.arcgis.com/O1JpcwDW8sjYuddV/arcgis/rest/services/State_Roads_TDA/FeatureServer/0', src: 'FDOT Transportation Data and Analytics, State Roads (RCI)' };
  const FRONTAGE_M = 30;  // parcel edge to state road centerline: covers typical right-of-way half-widths
  const NEAR_M = 60;      // no parcel found (point on a road): looser "near" check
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
  async function pointQuery(layerUrl, x, y, opt) {
    opt = opt || {};
    const q = new URLSearchParams({ geometry: opt.geometry || (x + ',' + y), geometryType: opt.geometryType || 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: opt.geom ? 'true' : 'false', outSR: '4326', f: 'json' });
    if (opt.distance) { q.set('distance', String(opt.distance)); q.set('units', 'esriSRUnit_Meter'); }
    if (opt.geom) return fetch(layerUrl + '/query?' + q, { signal: AbortSignal.timeout(15000) }).then(r => r.json()).then(d => { if (d.error) throw new Error(d.error.message || 'map error'); return (d.features || []).map(f => Object.assign({}, f.attributes, { __geometry: f.geometry })); });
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
    out.stateRoad = await stateRoadCheck(g, pq);
    if (out.stateRoad.roads) out.sources.push(STATE_ROADS.src);
    for (const i of L.info) {
      try {
        const rows = await pq(i.url, g.x, g.y);
        const vals = rows.map(a => a[i.field] + (i.extra && a[i.extra] != null ? ' ' + a[i.extra] : '')).filter(v => v && v !== 'undefined');
        if (vals.length) out.info.push({ label: i.label, value: (i.all ? vals : vals.slice(0, 1)).join(', ') });
      } catch (e) { /* info only */ }
    }
    return out;
  }

  // Frontage: state road centerline within FRONTAGE_M of the parcel outline (or NEAR_M of the point if no parcel).
  // Maps can't see the driveway: the user still confirms whether the site connects to it.
  async function stateRoadCheck(g, pq) {
    try {
      let rows = [], how = 'parcel';
      const parcel = (await pq(PARCELS[g.county], g.x, g.y, { geom: true }))[0];
      const box = parcel && parcel.__geometry && parcel.__geometry.rings ? bbox(parcel.__geometry.rings) : null;
      // A real parcel is small; anything over ~1 km across is a merged map shape, so fall back to the point.
      if (box && box.xmax - box.xmin < 0.01 && box.ymax - box.ymin < 0.01) {
        // The parcel's bounding box keeps the request short (full outlines can exceed URL limits).
        rows = await pq(STATE_ROADS.url, g.x, g.y, { geometry: JSON.stringify(box), geometryType: 'esriGeometryEnvelope', distance: FRONTAGE_M });
      } else { how = 'point'; rows = await pq(STATE_ROADS.url, g.x, g.y, { distance: NEAR_M }); }
      return roadsFrom(rows, how);
    } catch (e) { return { roads: null, how: 'error' }; }
  }
  function bbox(rings) {
    const pts = [].concat(...rings), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return { xmin: Math.min(...xs), ymin: Math.min(...ys), xmax: Math.max(...xs), ymax: Math.max(...ys), spatialReference: { wkid: 4326 } };
  }
  function roadsFrom(rows, how) {
    const roads = [...new Set((rows || []).map(a => String(a.ROUTE || ('SR ' + (a.RouteNum || ''))).replace(/\s+/g, ' ').trim()).filter(r => r && r !== 'SR'))];
    return { roads, how };
  }

  const api = { COUNTY_FIPS, LAYERS, PARCELS, STATE_ROADS, UTILITY_MAP, normalize, matchCity, mapUtilities, roadsFrom, bbox, stateRoadCheck, geocode, pointQuery, lookup };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.SiteLookup = api;
})(this);
