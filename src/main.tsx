import "./styles/index.css";
import "stablekit.ts/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Walkthrough } from "./Walkthrough";
import { Sandbox } from "./Sandbox";

const isSandbox = window.location.pathname === "/sandbox";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isSandbox ? <Sandbox /> : <Walkthrough />}
  </StrictMode>
);
