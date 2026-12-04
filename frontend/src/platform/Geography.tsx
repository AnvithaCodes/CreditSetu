import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { call, Editor, Page, Panel, pretty, Status, today, useResource } from "./client";
import { Button, Input, Select, Switch } from "../components/ui";
import type { Enterprise, User } from "./client";
import { useThemePalette } from "./themePalette";

type Coordinates = { latitude: number; longitude: number };
type Location = Coordinates & { purpose: string; provenance: string };
type Visit = Coordinates & {
  id: number; title: string; workflow_id: number; task_id: number; task_title: string; reviewer: string;
  scheduled_on: string; place_label: string; status: string; note: string; version: number;
};
type VisitOptions = {
  tasks: { id: number; title: string; case_title: string }[];
  reviewers: { id: number; name: string }[];
};
type Region = { state: string; district: string; enterprises: number; case_count: number; open_cases: number };
/** Where an enterprise sits on the portfolio map: its saved shopfront, or its district centre. */
type Placed = { enterprise: Enterprise; point: Coordinates; exact: boolean; label: string };

const statuses = ["scheduled", "in_progress", "completed", "cancelled"];
const reviewerRoles = new Set(["reviewer", "officer", "supervisor", "compliance", "admin"]);
const MAX_LOOKUPS = 60;

// Approximate centres of districts and cities (and, last, of states), used to place an
// enterprise that has no saved shopfront yet and to resolve a typed locality offline.
const DISTRICT_COORDS: Record<string, Coordinates> = {
  "mumbai suburban": { latitude: 19.1136, longitude: 72.8697 },
  "mumbai": { latitude: 19.076, longitude: 72.8777 },
  "thane": { latitude: 19.2183, longitude: 72.9781 },
  "pune": { latitude: 18.5204, longitude: 73.8567 },
  "nagpur": { latitude: 21.1458, longitude: 79.0882 },
  "nashik": { latitude: 19.9975, longitude: 73.7898 },
  "aurangabad": { latitude: 19.8762, longitude: 75.3433 },
  "coimbatore": { latitude: 11.0168, longitude: 76.9558 },
  "chennai": { latitude: 13.0827, longitude: 80.2707 },
  "madurai": { latitude: 9.9252, longitude: 78.1198 },
  "ernakulam": { latitude: 9.9816, longitude: 76.2999 },
  "kochi": { latitude: 9.9312, longitude: 76.2673 },
  "thiruvananthapuram": { latitude: 8.5241, longitude: 76.9366 },
  "lucknow": { latitude: 26.8467, longitude: 80.9462 },
  "kanpur": { latitude: 26.4499, longitude: 80.3319 },
  "varanasi": { latitude: 25.3176, longitude: 82.9739 },
  "rangareddy": { latitude: 17.3891, longitude: 78.3302 },
  "ranga reddy": { latitude: 17.3891, longitude: 78.3302 },
  "hyderabad": { latitude: 17.385, longitude: 78.4867 },
  "warangal": { latitude: 17.9689, longitude: 79.5941 },
  "bengaluru urban": { latitude: 12.9716, longitude: 77.5946 },
  "bengaluru": { latitude: 12.9716, longitude: 77.5946 },
  "bangalore": { latitude: 12.9716, longitude: 77.5946 },
  "malleswaram": { latitude: 13.0031, longitude: 77.5643 },
  "peenya": { latitude: 13.0285, longitude: 77.5197 },
  "mysuru": { latitude: 12.3052, longitude: 76.6552 },
  "tumakuru": { latitude: 13.3392, longitude: 77.114 },
  "hubballi": { latitude: 15.3647, longitude: 75.124 },
  "shivamogga": { latitude: 13.9299, longitude: 75.5681 },
  "chikkamagaluru": { latitude: 13.3161, longitude: 75.772 },
  "ballari": { latitude: 15.1394, longitude: 76.9214 },
  "mangaluru": { latitude: 12.9141, longitude: 74.856 },
  "belagavi": { latitude: 15.8497, longitude: 74.4977 },
  "udupi": { latitude: 13.3409, longitude: 74.7421 },
  "kolar": { latitude: 13.1367, longitude: 78.1292 },
  "new delhi": { latitude: 28.6139, longitude: 77.209 },
  "delhi": { latitude: 28.6139, longitude: 77.209 },
  "kolkata": { latitude: 22.5726, longitude: 88.3639 },
  "ahmedabad": { latitude: 23.0225, longitude: 72.5714 },
  "surat": { latitude: 21.1702, longitude: 72.8311 },
  "jaipur": { latitude: 26.9124, longitude: 75.7873 },
  "indore": { latitude: 22.7196, longitude: 75.8577 },
  "bhopal": { latitude: 23.2599, longitude: 77.4126 },
  "patna": { latitude: 25.5941, longitude: 85.1376 },
  "bhubaneswar": { latitude: 20.2961, longitude: 85.8245 },
  "guwahati": { latitude: 26.1445, longitude: 91.7362 },
  "chandigarh": { latitude: 30.7333, longitude: 76.7794 },
  "visakhapatnam": { latitude: 17.6868, longitude: 83.2185 },
};
const STATE_COORDS: Record<string, Coordinates> = {
  "maharashtra": { latitude: 19.7515, longitude: 75.7139 },
  "tamil nadu": { latitude: 11.1271, longitude: 78.6569 },
  "kerala": { latitude: 10.8505, longitude: 76.2711 },
  "uttar pradesh": { latitude: 26.8467, longitude: 80.9462 },
  "telangana": { latitude: 18.1124, longitude: 79.0193 },
  "karnataka": { latitude: 15.3173, longitude: 75.7139 },
  "andhra pradesh": { latitude: 15.9129, longitude: 79.74 },
  "gujarat": { latitude: 22.2587, longitude: 71.1924 },
  "rajasthan": { latitude: 27.0238, longitude: 74.2179 },
  "madhya pradesh": { latitude: 22.9734, longitude: 78.6569 },
  "west bengal": { latitude: 22.9868, longitude: 87.855 },
  "bihar": { latitude: 25.0961, longitude: 85.3131 },
  "odisha": { latitude: 20.9517, longitude: 85.0985 },
  "punjab": { latitude: 31.1471, longitude: 75.3412 },
  "delhi": { latitude: 28.6139, longitude: 77.209 },
};
const INDIA: Coordinates = { latitude: 21.5, longitude: 79 };

function position(p: Coordinates): L.LatLngTuple { return [p.latitude, p.longitude]; }
function label(text: string) {
  const node = document.createElement("span");
  node.textContent = text;
  return node;
}
function animate() { return !window.matchMedia("(prefers-reduced-motion: reduce)").matches; }
function centerMap(map: L.Map | null, point: Coordinates, zoom = 14) {
  map?.setView(position(point), zoom, { animate: animate() });
}
function fitPoints(map: L.Map | null, points: Coordinates[]) {
  if (!map || !points.length) return;
  if (points.length === 1) { centerMap(map, points[0], 11); return; }
  map.fitBounds(L.latLngBounds(points.map(position)), { padding: [36, 36], maxZoom: 12, animate: animate() });
}
function lookupPlace(text: string): Coordinates | null {
  const lower = text.toLowerCase();
  // Longest name first, so "mumbai suburban" wins over "mumbai".
  for (const key of Object.keys(DISTRICT_COORDS).sort((a, b) => b.length - a.length)) {
    if (lower.includes(key)) return DISTRICT_COORDS[key];
  }
  return null;
}
/** Approximate point for an enterprise without a saved shopfront: district, else state. */
function districtCentre(e: Pick<Enterprise, "district" | "state">): Coordinates | null {
  return lookupPlace(e.district || "") ?? STATE_COORDS[(e.state || "").toLowerCase()] ?? null;
}
function regionKey(state: string, district: string) { return `${state}|${district}`.toLowerCase(); }

async function geocodeAddress(query: string, fallback: string): Promise<Coordinates | null> {
  const q = query.trim();
  if (q) {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const data = (await res.json()) as Array<{ lat: string; lon: string }>;
        if (data.length) return { latitude: Number(data[0].lat), longitude: Number(data[0].lon) };
      }
    } catch {
      /* offline or blocked: fall back to the local district table */
    }
  }
  return lookupPlace(q) ?? lookupPlace(fallback);
}

function Swatch({ fill, ring, dashed = false }: { fill: string; ring: string; dashed?: boolean }) {
  return <span aria-hidden="true" className="plat-swatch" style={{ background: fill, borderColor: ring, borderStyle: dashed ? "dashed" : "solid" }} />;
}

export default function Geography({ enterprise, enterprises = [], onSelectEnterprise, user }: {
  enterprise?: Enterprise; enterprises?: Enterprise[]; onSelectEnterprise?: (id: number) => void; user?: User;
}) {
  const pal = useThemePalette();
  const container = useRef<HTMLDivElement>(null), map = useRef<L.Map | null>(null);
  const staff = Boolean(user && reviewerRoles.has(user.role));
  const own = useResource<Location | null>(enterprise ? "/enterprises/" + enterprise.id + "/location" : null);
  const visitBase = staff && enterprise ? "/enterprises/" + enterprise.id + "/map/visits" : null;
  const visits = useResource<Visit[]>(visitBase);
  const options = useResource<VisitOptions>(staff && enterprise ? "/enterprises/" + enterprise.id + "/map/review-options" : null);
  const regions = useResource<Region[]>(staff ? "/map/regions" : null);

  const [selectedVisit, setSelectedVisit] = useState<number>();
  const [placing, setPlacing] = useState(false);
  const placeOnClick = useRef(false);
  const [pickedCoords, setPickedCoords] = useState<Coordinates>();
  const [addressQuery, setAddressQuery] = useState("");
  const [locLabel, setLocLabel] = useState("Primary shopfront");
  const [shareOnMap, setShareOnMap] = useState(true);
  const [locBusy, setLocBusy] = useState(false);
  const [locError, setLocError] = useState("");
  const [visitFilter, setVisitFilter] = useState("active");
  const [showVisits, setShowVisits] = useState(true);
  const [showPortfolio, setShowPortfolio] = useState(true);
  const [tileError, setTileError] = useState(false);
  // Saved shopfronts of every enterprise in view (null = none saved), keyed by enterprise id.
  const [saved, setSaved] = useState<Record<number, Location | null>>({});
  const [savedRevision, setSavedRevision] = useState(0);
  const selectRef = useRef(onSelectEnterprise);
  selectRef.current = onSelectEnterprise;

  // Look up the saved shopfront of each enterprise once, to place the portfolio on the map.
  const portfolioIds = useMemo(() => enterprises.slice(0, MAX_LOOKUPS).map(e => e.id).join(","), [enterprises]);
  useEffect(() => {
    let alive = true;
    const ids = portfolioIds ? portfolioIds.split(",").map(Number) : [];
    void Promise.all(ids.map(id => call<Location | null>("/enterprises/" + id + "/location")
      .then(row => [id, row] as const).catch(() => [id, null] as const)))
      .then(rows => { if (alive) setSaved(Object.fromEntries(rows)); });
    return () => { alive = false; };
  }, [portfolioIds, savedRevision]);

  const placed = useMemo<Placed[]>(() => {
    const list = enterprises.length ? enterprises : enterprise ? [enterprise] : [];
    return list.flatMap((e): Placed[] => {
      const shop = e.id === enterprise?.id ? own.data ?? saved[e.id] : saved[e.id];
      if (shop) return [{ enterprise: e, point: shop, exact: true, label: shop.purpose }];
      const approx = districtCentre(e);
      return approx ? [{ enterprise: e, point: approx, exact: false, label: `${e.district} (approximate)` }] : [];
    });
  }, [enterprises, enterprise, own.data, saved]);
  const selectedPlace = placed.find(p => p.enterprise.id === enterprise?.id);

  const openByDistrict = useMemo(() => {
    const table = new Map<string, Region>();
    for (const r of regions.data || []) table.set(regionKey(r.state, r.district), r);
    return table;
  }, [regions.data]);
  const hasOpenCases = (e: Enterprise) => (openByDistrict.get(regionKey(e.state, e.district))?.open_cases ?? 0) > 0;

  const visibleVisits = useMemo(() => (visits.data || []).filter(visit => visitFilter === "all"
    || (visitFilter === "active" && ["scheduled", "in_progress"].includes(visit.status)) || visit.status === visitFilter), [visits.data, visitFilter]);
  const chosen = visibleVisits.find(visit => visit.id === selectedVisit);
  const visitCounts = useMemo(() => {
    const all = visits.data || [];
    return {
      open: all.filter(v => ["scheduled", "in_progress"].includes(v.status)).length,
      overdue: all.filter(v => v.status === "scheduled" && v.scheduled_on < today()).length,
      completed: all.filter(v => v.status === "completed").length,
    };
  }, [visits.data]);
  const openCases = (regions.data || []).reduce((sum, r) => sum + (r.open_cases || 0), 0);
  const pinned = placed.filter(p => p.exact).length;
  const districts = new Set(placed.map(p => regionKey(p.enterprise.state, p.enterprise.district))).size;

  useEffect(() => {
    if (!container.current) return;
    const m = L.map(container.current, { scrollWheelZoom: false }).setView(position(INDIA), 5);
    const tiles = import.meta.env.VITE_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    const layer = L.tileLayer(tiles, { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' });
    layer.on("tileerror", () => setTileError(true)); layer.on("tileload", () => setTileError(false)); layer.addTo(m);
    m.on("click", (event: L.LeafletMouseEvent) => {
      if (placeOnClick.current) {
        placeOnClick.current = false;
        setPlacing(false);
        setPickedCoords({ latitude: Number(event.latlng.lat.toFixed(6)), longitude: Number(event.latlng.lng.toFixed(6)) });
      }
    });
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  // Frame the selected enterprise (its shopfront closely, its district more loosely); with no
  // selection, frame the whole portfolio.
  const framedFor = useRef<string>("");
  useEffect(() => {
    const key = `${enterprise?.id ?? "all"}:${selectedPlace?.exact ? "exact" : selectedPlace ? "approx" : "none"}`;
    if (framedFor.current === key) return;
    if (selectedPlace) {
      framedFor.current = key;
      centerMap(map.current, selectedPlace.point, selectedPlace.exact ? 15 : 11);
    } else if (placed.length) {
      framedFor.current = key;
      fitPoints(map.current, placed.map(p => p.point));
    }
  }, [enterprise?.id, selectedPlace, placed]);

  useEffect(() => {
    setPickedCoords(undefined);
    setLocError("");
    if (own.data) setLocLabel(own.data.purpose || "Primary shopfront");
  }, [enterprise?.id, own.data]);

  useEffect(() => {
    const m = map.current; if (!m) return;
    const layer = L.layerGroup().addTo(m);
    for (const p of placed) {
      const current = p.enterprise.id === enterprise?.id;
      if (!current && !showPortfolio) continue;
      const busy = hasOpenCases(p.enterprise);
      L.circleMarker(position(p.point), {
        radius: current ? 13 : 10,
        weight: current ? 4 : 2,
        color: current ? pal.accent : busy ? pal.chart.saffron : pal.accent2,
        dashArray: p.exact ? undefined : "4 4",
        fillColor: busy ? pal.chart.saffron : pal.cyan,
        fillOpacity: p.exact ? .92 : .45,
      }).bindTooltip(label(`${p.enterprise.name} · ${p.enterprise.sector} · ${p.label}${busy ? " · open review cases" : ""}`))
        .on("click", () => { if (!current) selectRef.current?.(p.enterprise.id); })
        .addTo(layer);
    }
    if (pickedCoords) {
      L.circleMarker(position(pickedCoords), { radius: 9, color: pal.accent, weight: 3, fillColor: pal.surface, fillOpacity: 1 })
        .bindTooltip("Selected shop location (unsaved)").addTo(layer);
    }
    if (showVisits) for (const visit of visibleVisits) {
      L.circleMarker(position(visit), {
        radius: visit.id === selectedVisit ? 10 : 7, color: pal.surface, weight: 2,
        fillColor: visit.status === "completed" ? pal.approve : pal.accent, fillOpacity: .95,
      }).bindTooltip(label(visit.title + " · " + pretty(visit.status) + " · " + visit.scheduled_on))
        .on("click", () => setSelectedVisit(visit.id)).addTo(layer);
    }
    return () => { layer.remove(); };
    // hasOpenCases reads openByDistrict, listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placed, enterprise?.id, showPortfolio, openByDistrict, visibleVisits, selectedVisit, pickedCoords, showVisits, pal]);

  async function saveLocationByAddressOrPin() {
    if (!enterprise) return;
    setLocBusy(true);
    setLocError("");
    try {
      const fallback = `${enterprise.address || ""} ${enterprise.district} ${enterprise.state}`;
      const coords = pickedCoords ?? await geocodeAddress(addressQuery || fallback, fallback);
      if (!coords) {
        setLocError("Could not resolve that address. Click 'Pick shopfront on map' and click the shop location on the map instead.");
        return;
      }
      await call("/enterprises/" + enterprise.id + "/location", "PUT", {
        latitude: coords.latitude,
        longitude: coords.longitude,
        purpose: locLabel.trim() || "Primary shopfront",
        share_on_map: shareOnMap,
      });
      setPickedCoords(undefined);
      own.reload();
      setSavedRevision(v => v + 1);
      centerMap(map.current, coords);
    } catch (e) {
      setLocError((e as Error).message);
    } finally {
      setLocBusy(false);
    }
  }

  const sortedRegions = useMemo(() => [...(regions.data || [])]
    .sort((a, b) => b.open_cases - a.open_cases || b.enterprises - a.enterprises || a.district.localeCompare(b.district)), [regions.data]);
  const readyLocation = Boolean(own.data);
  const readyTask = Boolean(options.data?.tasks.length);

  return <Page title="Field verification map" description="See where your enterprises are, which areas have open review work, and plan shopfront field visits.">
    <div className="plat-kpis">
      <div className="plat-kpi"><span>Enterprises on the map</span><strong>{placed.length}</strong><small>{districts} district{districts === 1 ? "" : "s"}</small></div>
      <div className="plat-kpi"><span>Shopfronts pinned</span><strong>{pinned} / {placed.length}</strong><small>{placed.length - pinned} placed at district centre</small></div>
      <div className="plat-kpi"><span>Open review cases</span><strong>{staff ? openCases : "—"}</strong><small>{staff ? "Across your portfolio" : "Visible to review staff"}</small></div>
      <div className="plat-kpi"><span>Open field visits</span><strong>{staff ? visitCounts.open : "—"}</strong>
        <small>{staff ? `${visitCounts.overdue} overdue · ${visitCounts.completed} completed (${enterprise?.name ?? "this enterprise"})` : "Visible to review staff"}</small></div>
    </div>

    <div className="plat-split">
      <Panel title="Portfolio & field visits map">
        <div className="plat-tools">
          {enterprises.length > 1 && <Switch label="Show all enterprises" checked={showPortfolio} onChange={setShowPortfolio} />}
          {staff && <Switch label={`Field visits (${visibleVisits.length})`} checked={showVisits} onChange={setShowVisits} />}
          {placed.length > 1 && <Button size="sm" variant="secondary" onClick={() => fitPoints(map.current, placed.map(p => p.point))}>Whole portfolio</Button>}
          {selectedPlace && <Button size="sm" variant="secondary" onClick={() => centerMap(map.current, selectedPlace.point, selectedPlace.exact ? 15 : 11)}>
            {selectedPlace.exact ? "Zoom to shopfront" : "Zoom to district"}</Button>}
          {enterprise && <Button size="sm" variant={placing ? "primary" : "secondary"} aria-pressed={placing} onClick={() => { placeOnClick.current = !placeOnClick.current; setPlacing(placeOnClick.current); }}>
            {placing ? "Click the shop on the map…" : "Pick shopfront on map"}
          </Button>}
        </div>
        <div ref={container} className="plat-map plat-map--tall" aria-label="Interactive map of enterprises and field visits" />
        {tileError && <p role="status" className="plat-muted">The map tiles did not load. Enterprise and visit records below are unaffected.</p>}
        <ul className="plat-legend" aria-label="Map legend">
          <li><Swatch fill={pal.cyan} ring={pal.accent2} /> Pinned shopfront</li>
          <li><Swatch fill={pal.cyan} ring={pal.accent2} dashed /> Approximate (district centre)</li>
          {staff && <li><Swatch fill={pal.chart.saffron} ring={pal.chart.saffron} /> Open review cases</li>}
          <li><Swatch fill={pal.cyan} ring={pal.accent} /> Selected enterprise (larger)</li>
          {staff && <li><Swatch fill={pal.accent} ring={pal.surface} /> Scheduled / in-progress visit</li>}
          {staff && <li><Swatch fill={pal.approve} ring={pal.surface} /> Completed visit</li>}
        </ul>
        {enterprises.length > 1 && <p className="plat-muted">Click a marker to switch to that enterprise.</p>}
      </Panel>

      <div className="plat-stack">
        {enterprise && <Panel title={enterprise.name}>
          <ul className="plat-statlist">
            <li>Sector <b>{enterprise.sector || "—"}</b></li>
            <li>Location <b>{enterprise.district}, {enterprise.state}</b></li>
            <li>Shopfront <b>{own.data ? `${own.data.purpose} · pinned` : "Not pinned yet"}</b></li>
            {staff && <li>Open review cases in district <b>{openByDistrict.get(regionKey(enterprise.state, enterprise.district))?.open_cases ?? 0}</b></li>}
          </ul>
          {!own.data && <p className="plat-muted">Shown at the {enterprise.district} district centre until a shopfront is pinned below.</p>}
        </Panel>}

        {enterprise && (
          <Panel title={own.data ? "Update shopfront location" : "Pin the shopfront"}>
            <p className="plat-muted">Type the shop's area or city, or click <strong>Pick shopfront on map</strong> and click the shop.</p>
            <div className="plat-fields">
              <Input label="Shop address or locality" type="text" placeholder={`${enterprise.address || enterprise.district}, ${enterprise.state}`}
                value={addressQuery} onChange={e => { setAddressQuery(e.target.value); setPickedCoords(undefined); }} />
              <Input label="Location label" type="text" value={locLabel} onChange={e => setLocLabel(e.target.value)} />
              <Switch label="Show this location to authorised enterprise members" checked={shareOnMap} onChange={setShareOnMap} />
            </div>
            {pickedCoords && <p className="plat-pill">Pinned from map: {pickedCoords.latitude}, {pickedCoords.longitude}</p>}
            {own.data && !pickedCoords && <p className="plat-muted">Currently saved: {own.data.purpose} ({own.data.latitude.toFixed(4)}, {own.data.longitude.toFixed(4)})</p>}
            <Status error={locError} />
            <div className="plat-tools">
              <Button disabled={locBusy} onClick={() => void saveLocationByAddressOrPin()}>
                {locBusy ? "Resolving & saving…" : "Find & save shop location"}
              </Button>
            </div>
          </Panel>
        )}
      </div>
    </div>

    {staff && sortedRegions.length > 0 && <Panel title="Workload by district">
      <p className="plat-muted">Districts with the most open review cases first. Click one to look at it on the map.</p>
      <div className="plat-feed plat-feed--grid">{sortedRegions.map(r => {
        const point = lookupPlace(r.district) ?? STATE_COORDS[r.state.toLowerCase()];
        return <button key={regionKey(r.state, r.district)} type="button" disabled={!point}
          onClick={() => { if (point) { centerMap(map.current, point, 11); map.current?.getContainer().scrollIntoView({ behavior: animate() ? "smooth" : "auto", block: "center" }); } }}>
          <span className="plat-region-name">{r.district}, {r.state}</span>
          <small>{r.enterprises} enterprise{r.enterprises === 1 ? "" : "s"} · {r.case_count} case{r.case_count === 1 ? "" : "s"}</small>
          <span className={r.open_cases ? "plat-pill plat-pill--warn" : "plat-pill matched"}>{r.open_cases ? `${r.open_cases} open` : "No open cases"}</span>
        </button>;
      })}</div>
    </Panel>}

    {staff && enterprise && visitBase && <div className="plat-split">
      <Panel title="Schedule a shopfront field visit">
        <Status error={options.error} busy={options.busy} />
        {!options.busy && (!readyTask || !readyLocation) ? <div>
          <p>A visit needs two things for <strong>{enterprise.name}</strong>:</p>
          <ol className="plat-checklist-steps">
            <li data-done={readyLocation}>{readyLocation ? "✓" : "○"} A pinned shopfront location {readyLocation ? "" : "— pin it in the panel above"}</li>
            <li data-done={readyTask}>{readyTask ? "✓" : "○"} An open review task {readyTask ? "" : <>— <Link to="/workflow">open the review workflow</Link></>}</li>
          </ol>
        </div> :
          options.data && <Editor key={enterprise.id} fields={[
            { name: "title", label: "Visit purpose", initial: "Shopfront verification" },
            { name: "task_id", label: "Linked workflow task", options: options.data.tasks.map(t => ({ value: t.id, label: t.case_title + " · " + t.title })) },
            { name: "reviewer_id", label: "Assigned reviewer", initial: user?.id, options: options.data.reviewers.map(u => ({ value: u.id, label: u.name })) },
            { name: "scheduled_on", label: "Visit date", type: "date", initial: today() },
            { name: "note", label: "Preparation note", optional: true },
          ]} button="Schedule shop visit" submit={async body => {
            const visit = await call<Visit>(visitBase, "POST", { ...body, place_id: null });
            setVisitFilter("active"); setSelectedVisit(visit.id); setShowVisits(true); centerMap(map.current, visit); visits.reload();
          }} />}
      </Panel>
      <Panel title="Field visit register">
        <Select label="Visit status" value={visitFilter} onChange={e => { setVisitFilter(e.target.value); setSelectedVisit(undefined); }}
          options={[{ value: "active", label: "Open visits" }, { value: "all", label: "All" }, ...statuses.map(status => ({ value: status, label: pretty(status) }))]} />
        <Status error={visits.error} busy={visits.busy} />
        {!visibleVisits.length && !visits.busy && <p className="plat-empty">No visits match this filter.</p>}
        <div className="plat-feed">{visibleVisits.map(visit => <button key={visit.id} aria-pressed={selectedVisit === visit.id}
          onClick={() => { setSelectedVisit(visit.id); centerMap(map.current, visit); }}>
          {visit.title}<small>{visit.scheduled_on} · {visit.reviewer} · {pretty(visit.status)}
            {visit.status === "scheduled" && visit.scheduled_on < today() ? " · overdue" : ""}</small></button>)}</div>
        {chosen && <div className="plat-source">
          <h3>{chosen.title}</h3><p>{chosen.place_label} · {chosen.reviewer}</p>
          {chosen.status === "scheduled" && chosen.scheduled_on < today() && <p role="status">Scheduled date has passed.</p>}
          <Link to={"/workflow?workflow=" + chosen.workflow_id + "&task=" + chosen.task_id}>Open case task · {chosen.task_title} ↗</Link>
          {["scheduled", "in_progress"].includes(chosen.status) ? <Editor key={chosen.id + ":" + chosen.version} fields={[
            { name: "status", label: "Update visit status", initial: chosen.status, options: statuses
              .filter(s => chosen.status === "scheduled" || s !== "scheduled").map(status => ({ value: status, label: pretty(status) })) },
            { name: "scheduled_on", label: "Reschedule date", type: "date", optional: true },
            { name: "note", label: "Visit notes", initial: chosen.note, optional: true },
          ]} button="Save visit update" submit={async body => {
            await call(visitBase + "/" + chosen.id, "PATCH", { ...body, version: chosen.version });
            setVisitFilter("all"); visits.reload();
          }} /> : <p className="plat-muted">{chosen.note || "No visit notes recorded."}</p>}
        </div>}
      </Panel>
    </div>}
  </Page>;
}
