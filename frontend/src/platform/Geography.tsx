import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { call, Editor, Page, Panel, pretty, Status, today, useResource } from "./client";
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

const statuses = ["scheduled", "in_progress", "completed", "cancelled"];
const reviewerRoles = new Set(["reviewer", "officer", "supervisor", "compliance", "admin"]);

const DISTRICT_COORDS: Record<string, Coordinates> = {
  "bengaluru": { latitude: 12.9716, longitude: 77.5946 },
  "bengaluru urban": { latitude: 12.9716, longitude: 77.5946 },
  "malleswaram": { latitude: 13.0031, longitude: 77.5643 },
  "peenya": { latitude: 13.0285, longitude: 77.5197 },
  "mysuru": { latitude: 12.3052, longitude: 76.6552 },
  "tumakuru": { latitude: 13.3392, longitude: 77.1140 },
  "hubballi": { latitude: 15.3647, longitude: 75.1240 },
  "shivamogga": { latitude: 13.9299, longitude: 75.5681 },
  "chikkamagaluru": { latitude: 13.3161, longitude: 75.7720 },
  "ballari": { latitude: 15.1394, longitude: 76.9214 },
  "mangaluru": { latitude: 12.9141, longitude: 74.8560 },
  "belagavi": { latitude: 15.8497, longitude: 74.4977 },
  "udupi": { latitude: 13.3409, longitude: 74.7421 },
  "kolar": { latitude: 13.1367, longitude: 78.1292 },
};

function position(p: Coordinates): L.LatLngTuple { return [p.latitude, p.longitude]; }
function label(text: string) {
  const node = document.createElement("span");
  node.textContent = text;
  return node;
}
function centerMap(map: L.Map | null, point: Coordinates) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  map?.setView(position(point), 14, { animate: !reduced });
}

async function geocodeAddress(query: string, fallbackDistrict?: string): Promise<Coordinates | null> {
  const q = query.trim();
  if (q) {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
      if (res.ok) {
        const data = (await res.json()) as Array<{ lat: string; lon: string }>;
        if (data.length) return { latitude: Number(data[0].lat), longitude: Number(data[0].lon) };
      }
    } catch {
      /* offline or blocked — fall back to local district lookup */
    }
  }
  const lower = (q || fallbackDistrict || "").toLowerCase();
  for (const [key, coords] of Object.entries(DISTRICT_COORDS)) {
    if (lower.includes(key)) return coords;
  }
  return null;
}

export default function Geography({ enterprise, user }: { enterprise?: Enterprise; user?: User }) {
  const pal = useThemePalette();
  const container = useRef<HTMLDivElement>(null), map = useRef<L.Map | null>(null);
  const staff = Boolean(user && reviewerRoles.has(user.role));
  const own = useResource<Location | null>(enterprise ? "/enterprises/" + enterprise.id + "/location" : null);
  const visitBase = staff && enterprise ? "/enterprises/" + enterprise.id + "/map/visits" : null;
  const visits = useResource<Visit[]>(visitBase);
  const options = useResource<VisitOptions>(staff && enterprise ? "/enterprises/" + enterprise.id + "/map/review-options" : null);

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
  const [showEnterprise, setShowEnterprise] = useState(true);
  const [tileError, setTileError] = useState(false);

  useEffect(() => {
    setPickedCoords(undefined);
    setLocError("");
    if (own.data) {
      setLocLabel(own.data.purpose || "Primary shopfront");
      centerMap(map.current, own.data);
    }
  }, [enterprise?.id, own.data]);

  const visibleVisits = useMemo(() => (visits.data || []).filter(visit => visitFilter === "all"
    || (visitFilter === "active" && ["scheduled", "in_progress"].includes(visit.status)) || visit.status === visitFilter), [visits.data, visitFilter]);
  const chosen = visibleVisits.find(visit => visit.id === selectedVisit);

  useEffect(() => {
    if (!container.current) return;
    const m = L.map(container.current, { scrollWheelZoom: false }).setView([12.975, 77.59], 12);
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

  useEffect(() => {
    const m = map.current; if (!m) return;
    const layer = L.layerGroup().addTo(m);
    if (showEnterprise && own.data) {
      L.circleMarker(position(own.data), { radius: 9, color: pal.accent, fillColor: pal.cyan, fillOpacity: .92 })
        .bindTooltip(label(`${enterprise?.name || "Enterprise"} · ${own.data.purpose}`)).addTo(layer);
    }
    if (pickedCoords) {
      L.circleMarker(position(pickedCoords), { radius: 8, color: pal.accent, fillColor: pal.surface, fillOpacity: 1 })
        .bindTooltip("Selected shop location (unsaved)").addTo(layer);
    }
    if (showVisits) for (const visit of visibleVisits) {
      L.circleMarker(position(visit), {
        radius: visit.id === selectedVisit ? 10 : 8, color: pal.surface, weight: 2,
        fillColor: visit.status === "completed" ? pal.approve : pal.accent, fillOpacity: .95,
      }).bindTooltip(label(visit.title + " · " + pretty(visit.status)))
        .on("click", () => setSelectedVisit(visit.id)).addTo(layer);
    }
    return () => { layer.remove(); };
  }, [visibleVisits, selectedVisit, own.data, pickedCoords, showEnterprise, showVisits, enterprise?.name, pal]);

  async function saveLocationByAddressOrPin() {
    if (!enterprise) return;
    setLocBusy(true);
    setLocError("");
    try {
      const coords = pickedCoords ?? await geocodeAddress(addressQuery || `${enterprise.address || ""}, ${enterprise.district}, ${enterprise.state}`, enterprise.district);
      if (!coords) {
        setLocError("Could not resolve that address. Click 'Pick shopfront on map' and click the shop location on the map instead.");
        setLocBusy(false);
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
      centerMap(map.current, coords);
    } catch (e) {
      setLocError((e as Error).message);
    } finally {
      setLocBusy(false);
    }
  }

  return <Page title="Field verification map" description="Pin the enterprise shopfront by address or map click and coordinate workflow-linked field visits.">
    <div className="plat-split">
      <Panel title="Shopfront & field visits map">
        <div className="plat-tools">
          {own.data && <label><input type="checkbox" checked={showEnterprise} onChange={e => setShowEnterprise(e.target.checked)} /> Enterprise shopfront</label>}
          {own.data && <button type="button" onClick={() => { if (own.data) { setShowEnterprise(true); centerMap(map.current, own.data); } }}>Center on shopfront</button>}
          {staff && <label><input type="checkbox" checked={showVisits} onChange={e => setShowVisits(e.target.checked)} /> Field visits ({visibleVisits.length})</label>}
          {enterprise && <button type="button" aria-pressed={placing} onClick={() => { placeOnClick.current = !placeOnClick.current; setPlacing(placeOnClick.current); }}>
            {placing ? "Click anywhere on map…" : "Pick shopfront on map"}
          </button>}
        </div>
        <div ref={container} className="plat-map" aria-label="Interactive shopfront and field visits map" />
        {tileError && <p role="status" className="plat-muted">The tile provider did not respond. Visit and shopfront records are still active below.</p>}
        <p className="plat-muted">Blue marker = Enterprise shopfront · Purple = Scheduled/In-progress visit · Green = Completed visit</p>
      </Panel>

      {enterprise && (
        <Panel title="Set shopfront location">
          <p className="plat-muted">Enter the shop address/locality or click <strong>Pick shopfront on map</strong> — coordinates are resolved automatically.</p>
          <div className="plat-fields">
            <label>Shop address or locality
              <input type="text" placeholder={`${enterprise.address || enterprise.district}, ${enterprise.state}`}
                value={addressQuery} onChange={e => { setAddressQuery(e.target.value); setPickedCoords(undefined); }} />
            </label>
            <label>Location label
              <input type="text" value={locLabel} onChange={e => setLocLabel(e.target.value)} />
            </label>
            <label><input type="checkbox" checked={shareOnMap} onChange={e => setShareOnMap(e.target.checked)} /> Show this location to authorised enterprise members</label>
          </div>
          {pickedCoords && <p className="plat-pill">Pinned from map: {pickedCoords.latitude}, {pickedCoords.longitude}</p>}
          {own.data && !pickedCoords && <p className="plat-muted">Currently saved: {own.data.purpose} ({own.data.latitude.toFixed(4)}, {own.data.longitude.toFixed(4)})</p>}
          <Status error={locError} />
          <div className="plat-tools">
            <button type="button" className="plat-primary" disabled={locBusy} onClick={() => void saveLocationByAddressOrPin()}>
              {locBusy ? "Resolving & saving…" : "Find & save shop location"}
            </button>
          </div>
        </Panel>
      )}
    </div>

    {staff && enterprise && visitBase && <div className="plat-split">
      <Panel title="Schedule shopfront field visit">
        <Status error={options.error} busy={options.busy} />
        {!options.data?.tasks.length || !own.data ? <p className="plat-empty">Ensure this enterprise has a saved shopfront location and an open workflow task.</p> :
          <Editor key={enterprise.id} fields={[
            { name: "title", label: "Visit purpose" },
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
        <label>Visit status<select value={visitFilter} onChange={e => { setVisitFilter(e.target.value); setSelectedVisit(undefined); }}>
          <option value="active">Open visits</option><option value="all">All</option>
          {statuses.map(status => <option value={status} key={status}>{pretty(status)}</option>)}</select></label>
        <Status error={visits.error} busy={visits.busy} />
        {!visibleVisits.length && !visits.busy && <p className="plat-empty">No visits match this filter.</p>}
        <div className="plat-feed">{visibleVisits.map(visit => <button key={visit.id} aria-pressed={selectedVisit === visit.id}
          onClick={() => { setSelectedVisit(visit.id); centerMap(map.current, visit); }}>
          {visit.title}<small>{visit.scheduled_on} · {visit.reviewer} · {pretty(visit.status)}</small></button>)}</div>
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
