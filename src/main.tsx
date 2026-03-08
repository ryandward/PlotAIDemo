import "./styles/index.css";
import "stablekit.ts/styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Walkthrough } from "./Walkthrough";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Walkthrough />
  </StrictMode>
);
