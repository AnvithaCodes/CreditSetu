import { useAuth } from "../auth";
import { RouteTabs } from "../components/ui";
import { navSimplified } from "../navModel";
import "./research.css";

/** Research workspace links (classic navigation only: the simplified sidebar and the Model lab
 *  hub tabs already cover these pages). */
export function ResearchNavigation() {
  const { session } = useAuth();
  if (navSimplified()) return null;
  const researcher = session?.role === "researcher";
  return (
    <RouteTabs
      label="Research workspace"
      tabs={[
        ...(researcher ? [{ to: "/research/model", label: "Model & experiments" }] : []),
        { to: "/model-lab", label: "XGBoost Model Lab" },
        { to: "/observatory", label: "3D Observatory" },
        ...(researcher ? [{ to: "/admin", label: "Data Explorer" }] : []),
      ]}
    />
  );
}
