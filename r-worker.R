#!/usr/bin/env Rscript
# Persistent R worker — loads libraries once, processes jobs via JSON stdin/stdout.
# Starts httpgd graphics device for live plot serving.
#
# Each job is one JSON line: { data_path, code, png_path?, width?, height? }
# Each response is one JSON line: { ok, output?, error?, warnings?, plot_index? }

suppressPackageStartupMessages({
  pkgs <- readLines("r-packages.txt")
  pkgs <- pkgs[nzchar(trimws(pkgs))]
  for (p in pkgs) {
    if (!requireNamespace(p, quietly = TRUE)) {
      message(paste0("R worker: package '", p, "' not available, skipping"))
    } else {
      library(p, character.only = TRUE)
    }
  }
})

# Start httpgd graphics device
.httpgd_port <- NULL
.httpgd_dev <- NULL
if (requireNamespace("httpgd", quietly = TRUE)) {
  httpgd::hgd(port = 0, token = FALSE, silent = TRUE)
  .httpgd_port <- httpgd::hgd_details()$port
  .httpgd_dev <- dev.cur()  # remember the device number
  message(paste0("HTTPGD_PORT:", .httpgd_port))
} else {
  message("R worker: httpgd not available, falling back to PNG")
}

# ── Sandboxed eval: run LLM code in an isolated environment ───────
# The sandbox gets `df` and all loaded packages, but variable mutations
# cannot leak into the global environment between jobs.
.safe_eval <- function(code_text, df) {
  sandbox <- new.env(parent = globalenv())
  sandbox$df <- df
  eval(parse(text = code_text), envir = sandbox)
}

# ── Graphics state reset: nuke every device except httpgd ─────────
# After an error mid-draw, stale devices can corrupt subsequent plots.
# This closes anything the LLM code may have opened (png, pdf, etc.)
# and ensures httpgd is the active device for the next job.
.reset_graphics <- function() {
  open_devs <- dev.list()
  if (length(open_devs) > 0 && !is.null(.httpgd_dev)) {
    for (d in open_devs) {
      if (d != .httpgd_dev) tryCatch(dev.off(d), error = function(e) NULL)
    }
    # Restore httpgd as active device
    if (.httpgd_dev %in% dev.list()) {
      dev.set(.httpgd_dev)
    }
  } else if (length(open_devs) > 0 && is.null(.httpgd_dev)) {
    # PNG fallback mode — close everything
    for (d in open_devs) tryCatch(dev.off(d), error = function(e) NULL)
  }
}

# ── Query httpgd /state with retries ─────────────────────────────
# httpgd's Crow thread can be momentarily busy after a plot render.
# Retry a few times before giving up, so a transient hiccup doesn't
# become the reported error.
.httpgd_state <- function(max_retries = 3) {
  for (i in seq_len(max_retries)) {
    res <- tryCatch(
      jsonlite::fromJSON(paste0("http://127.0.0.1:", .httpgd_port, "/state")),
      error = function(e) NULL
    )
    if (!is.null(res)) return(res)
    Sys.sleep(0.05 * i)
  }
  stop("httpgd /state unreachable after retries — device may be dead")
}

input <- file("stdin", open = "r", blocking = FALSE)

cat("READY\n", file = stderr())
flush(stderr())

repeat {
  # Non-blocking read — yields R event loop so httpgd can serve plots
  line <- tryCatch(
    readLines(con = input, n = 1, warn = FALSE),
    error = function(e) NULL  # stdin closed → parent died
  )

  if (is.null(line)) break  # connection error → exit

  if (length(line) == 0 || !nzchar(line)) {
    Sys.sleep(0.02)  # No data yet, yield to R event loop (httpgd serves here)
    next
  }

  job <- tryCatch(jsonlite::fromJSON(line), error = function(e) NULL)
  if (is.null(job)) {
    cat(jsonlite::toJSON(list(ok = FALSE, error = "Invalid JSON"), auto_unbox = TRUE), "\n", sep = "")
    flush(stdout())
    next
  }

  warn_msgs <- character(0)
  root_error <- NULL

  result <- tryCatch({
    df <- readr::read_csv(job$data_path, show_col_types = FALSE)

    withCallingHandlers({
      if (!is.null(job$png_path) && is.null(.httpgd_port)) {
        # PNG fallback when httpgd not available
        png(job$png_path, width = as.integer(job$width %||% 600),
            height = as.integer(job$height %||% 450), res = 150)
        .result <- .safe_eval(job$code, df)
        if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
        dev.off()
        list(ok = TRUE)
      } else if (!is.null(.httpgd_port)) {
        # httpgd mode — eval + print are separate tryCatch blocks so we
        # always know whether the error was from user code or from httpgd.
        .plot_error <- NULL
        .result <- tryCatch({
          .r <- .safe_eval(job$code, df)
          if (inherits(.r, "gg") || inherits(.r, "patchwork")) print(.r)
          .r
        }, error = function(e) {
          .plot_error <<- conditionMessage(e)
          NULL
        })

        if (!is.null(.plot_error)) stop(.plot_error)

        # Plot succeeded — query httpgd for the index (with retries)
        Sys.sleep(0.05)
        .hstate <- .httpgd_state()
        plot_index <- .hstate$hsize - 1L
        list(ok = TRUE, plot_index = plot_index)
      } else {
        # Stats mode — capture text output
        .output <- capture.output(.safe_eval(job$code, df))
        list(ok = TRUE, output = paste(.output, collapse = "\n"))
      }
    }, warning = function(w) {
      warn_msgs <<- c(warn_msgs, conditionMessage(w))
      invokeRestart("muffleWarning")
    })
  }, error = function(e) {
    root_error <<- conditionMessage(e)
    NULL
  })

  # ── Post-job cleanup: always reset graphics state ───────────────
  .reset_graphics()

  if (is.null(result)) {
    result <- list(ok = FALSE, error = root_error %||% "Unknown R error")
  }

  if (length(warn_msgs) > 0) result$warnings <- paste(warn_msgs, collapse = "\n")
  cat(jsonlite::toJSON(result, auto_unbox = TRUE), "\n", sep = "")
  flush(stdout())

  suppressWarnings(rm(
    df, job, result, warn_msgs, root_error,
    .result, .r, .plot_error, .hstate, plot_index, .output,
    envir = environment()
  ))
  gc()
}
