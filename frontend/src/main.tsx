import { startTransition, StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Self-hosted fonts — no CDN.
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/sora/600.css";
import "@fontsource/sora/700.css";
import "@fontsource/noto-sans-devanagari/400.css";
import "@fontsource/noto-sans-devanagari/600.css";
import "@fontsource/noto-sans-tamil/400.css";
import "@fontsource/noto-sans-tamil/600.css";
import "@fontsource/noto-sans-telugu/400.css";
import "@fontsource/noto-sans-telugu/600.css";
import "@fontsource/noto-sans-kannada/400.css";
import "@fontsource/noto-sans-kannada/600.css";

import "./design/tokens.css";
import "./design/base.css";
import "./design/components.css";
import "./design/nova.css";
import "./motion/motion.css";
import "./i18n";

import { App } from "./AppRoot";
import { warmRoute } from "./routes";
import { primeSession } from "./auth";
import { FpsOverlay, MotionProvider } from "./motion";
import { registerServiceWorker } from "./lib/pwa";
import "./native/native.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found");

// Start the session check and the current route's chunks now, in parallel, instead of one
// after the other once React has rendered.
primeSession();
registerServiceWorker();
warmRoute(window.location.pathname);

// The first render is a transition: React builds the tree in ~5 ms slices (yielding to the
// browser) instead of one long task. The prerendered landing stays on screen until it commits.
const reactRoot = createRoot(root);
startTransition(() => {
  reactRoot.render(
    <StrictMode>
      <MotionProvider>
        <App />
        <FpsOverlay />
      </MotionProvider>
    </StrictMode>,
  );
});
