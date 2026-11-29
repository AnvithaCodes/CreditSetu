import { useParams } from "react-router-dom";
import { SharedPassport } from "./Lifecycle";
import "./platform.css";

export default function SharedPassportPage() {
  const { token } = useParams();
  return <main className="plat-shell plat-public"><SharedPassport token={token || ""} /></main>;
}
