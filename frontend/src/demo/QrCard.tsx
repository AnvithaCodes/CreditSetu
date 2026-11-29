import { useEffect, useState } from "react";

/** The public demo URL (VITE_PUBLIC_DEMO_URL at build time, else this site) with ?tour=1. */
export function demoUrl(): string {
  const base = (import.meta.env.VITE_PUBLIC_DEMO_URL as string | undefined)?.replace(/\/+$/, "") || window.location.origin;
  return `${base}/?tour=1`;
}

/**
 * A QR code that opens the 90-second demo on a phone. The encoder (qrcode-generator) loads
 * only when this card is shown; the code is drawn as one SVG path in the --qr-ink / --qr-bg
 * tokens (dark on light in both themes, as scanners expect).
 */
export function QrCard({
  url = demoUrl(),
  caption = "Scan to run the 90-second demo on your phone",
  showUrl = true,
}: {
  url?: string;
  caption?: string;
  showUrl?: boolean;
}) {
  const [path, setPath] = useState<{ d: string; size: number } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    import("qrcode-generator").then(
      ({ default: qrcode }) => {
        const qr = qrcode(0, "M");
        qr.addData(url);
        qr.make();
        const n = qr.getModuleCount();
        let d = "";
        for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
        if (alive) setPath({ d, size: n + 8 });
      },
      () => alive && setError(true),
    );
    return () => {
      alive = false;
    };
  }, [url]);

  return (
    <figure className="cs-qr" data-url={url}>
      {path ? (
        <svg className="cs-qr__svg" viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label={`QR code for ${url}`} shapeRendering="crispEdges">
          <rect className="cs-qr__bg" width={path.size} height={path.size} />
          <path className="cs-qr__ink" d={path.d} />
        </svg>
      ) : (
        <div
          className="cs-qr__svg cs-qr__svg--loading"
          role={showUrl ? "status" : undefined}
          aria-busy={!error}
          aria-label={error ? "QR code unavailable" : "Drawing the QR code"}
        />
      )}
      <figcaption className="cs-qr__caption">
        {caption}
        {showUrl ? <span className="cs-qr__url">{url}</span> : null}
      </figcaption>
    </figure>
  );
}
