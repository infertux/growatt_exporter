import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { loadSite } from "./core/config";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
loadSite().then(
  site => root.render(<StrictMode><App site={site} /></StrictMode>),
  error => { console.error(error); root.render(<div className="wrap"><section className="panel failed"><h2>The page could not start</h2><p>{String(error.message ?? error)}</p></section></div>); },
);
