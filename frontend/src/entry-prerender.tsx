/**
 * Build-time prerender of the public landing ("/", signed out). `scripts/prerender.mjs` renders
 * this to HTML and puts it in dist/index.html as a <template>; an inline script shows it at
 * once on "/" for signed-out visitors, so the first paint (and LCP) does not wait for the JS
 * bundle. React then renders the same loading-state markup over it: nothing shifts.
 */
import { renderToString } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { AuthProvider } from "./auth";
import { ThemeProvider } from "./theme";
import { MotionProvider } from "./motion";
import { LandingPage } from "./pages/LandingPage";
import "./i18n";

export function render(): string {
  return renderToString(
    <MotionProvider>
      <AuthProvider>
        <ThemeProvider role={undefined}>
          <StaticRouter location="/">
            <LandingPage />
          </StaticRouter>
        </ThemeProvider>
      </AuthProvider>
    </MotionProvider>,
  );
}
