import { HERO_LAYERS, ILLUSTRATIONS, type Illustration } from "../../brand/illustrations";

const SINGLE = {
  result: ILLUSTRATIONS.shieldCheck,
  consent: ILLUSTRATIONS.shieldCheck,
  improve: ILLUSTRATIONS.stairsImprove,
  help: ILLUSTRATIONS.copilotMascot,
  passport: ILLUSTRATIONS.passportBooklet,
} as const;

export type PageArtKind = keyof typeof SINGLE | "street";

function Art({ art, className }: { art: Illustration; className: string }) {
  return <img className={className} src={art.src} width={art.width} height={art.height} alt="" decoding="async" />;
}

/**
 * The decorative scene at the end of a page header: the Setu arch with either the shop street
 * (home, tracking) or the page's own object. Hidden from assistive tech and on phones.
 */
export function PageArt({ kind }: { kind: PageArtKind }) {
  return (
    <div className={`cs-greet__art cs-greet__art--${kind}`} aria-hidden="true">
      <Art art={HERO_LAYERS.arch} className="cs-greet__arch" />
      {kind === "street" ? (
        <>
          <Art art={HERO_LAYERS.kirana} className="cs-greet__shop" />
          <Art art={HERO_LAYERS.shopkeeper} className="cs-greet__person" />
        </>
      ) : (
        <Art art={SINGLE[kind]} className="cs-greet__object" />
      )}
    </div>
  );
}
