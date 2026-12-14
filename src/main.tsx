import "stablekit.ts/styles.css";
import "./styles/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { registerOptionalFonts } from "./lib/fonts";
import { Sandbox } from "./Sandbox";
import { Shell } from "./Shell";

registerOptionalFonts();

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element to mount into");

const app = window.location.pathname === "/sandbox" ? <Sandbox /> : <Shell />;

createRoot(root).render(<StrictMode>{app}</StrictMode>);
