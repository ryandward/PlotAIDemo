import type { ToolHandler } from "./types";
import { writeNoteHandler } from "./write-note";
import { readNotesHandler } from "./read-notes";
import { runSqlHandler } from "./run-sql";
import { runRHandler } from "./run-r";
import { showHeatmapHandler } from "./show-heatmap";
import { requestFigureHandler } from "./request-figure";

const handlers = new Map<string, ToolHandler>();

function register(h: ToolHandler) {
  handlers.set(h.name, h);
}

register(writeNoteHandler);
register(readNotesHandler);
register(runSqlHandler);
register(runRHandler);
register(showHeatmapHandler);
register(requestFigureHandler);

export function getHandler(name: string): ToolHandler | undefined {
  return handlers.get(name);
}
