import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/ibm-plex-sans-arabic/400.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Gate } from "./Login";
import "./style.css";

createRoot(document.getElementById("root")!).render(<Gate><App /></Gate>);
