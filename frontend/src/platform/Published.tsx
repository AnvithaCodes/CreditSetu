import { NavLink } from "react-router-dom";
import { useAuth } from "../auth";
import { useResource, Status } from "./client";
import { FairnessPage } from "./FairnessPage";
import { ResearchPage } from "./ResearchPage";
import type { ModelCard } from "./researchApi";
import "./research.css";

export function ResearchNavigation() {
  const { session } = useAuth();
  return (
    <nav className="plat-segments plat-research-nav" aria-label="Research workspace">
      {session?.role === "researcher" && <NavLink to="/research/model">Model &amp; experiments</NavLink>}
      <NavLink to="/research/model-lab">XGBoost Model Lab</NavLink>
      <NavLink to="/observatory">3D Observatory</NavLink>
      {session?.role === "researcher" && <NavLink to="/admin">Data Explorer</NavLink>}
    </nav>
  );
}

export default function Published({ fairness }: { fairness: boolean }) {
  const card = useResource<ModelCard>(fairness ? null : "/model-card");
  return (
    <>
      <ResearchNavigation />
      <div className="published-research">
        {fairness ? (
          <FairnessPage />
        ) : card.data ? (
          <ResearchPage card={card.data} />
        ) : (
          <Status busy={card.busy} error={card.error} />
        )}
      </div>
    </>
  );
}
