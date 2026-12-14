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

# ── httpgd lifecycle ──────────────────────────────────────────────

.httpgd_available <- requireNamespace("httpgd", quietly = TRUE)
.httpgd_dev <- NULL

.start_httpgd <- function() {
  httpgd::hgd(port = 0, token = FALSE, silent = TRUE)
  .httpgd_dev <<- dev.cur()
  port <- httpgd::hgd_details()$port
  # Emit on stderr so Express can update its proxy target
  message(paste0("HTTPGD_PORT:", port))
}

.ensure_httpgd <- function() {
  if (!.httpgd_available) return(FALSE)
  # Device still alive?
  alive <- !is.null(.httpgd_dev) &&
    (.httpgd_dev %in% dev.list()) &&
    !is.null(tryCatch(unigd::ugd_state(), error = function(e) NULL))
  if (alive) return(TRUE)
  # Dead or never started — (re)start
  if (!is.null(.httpgd_dev)) {
    tryCatch(dev.off(.httpgd_dev), error = function(e) NULL)
    message("R worker: httpgd device died, restarting...")
  }
  tryCatch({
    .start_httpgd()
    TRUE
  }, error = function(e) {
    message(paste0("R worker: httpgd restart failed: ", conditionMessage(e)))
    .httpgd_dev <<- NULL
    FALSE
  })
}

# Initial start
if (.httpgd_available) {
  .start_httpgd()
} else {
  message("R worker: httpgd not available, falling back to PNG")
}

# ── Sandboxed eval ────────────────────────────────────────────────

.safe_eval <- function(code_text, df) {
  sandbox <- new.env(parent = globalenv())
  sandbox$df <- df
  eval(parse(text = code_text), envir = sandbox)
}

# ── Graphics cleanup: close stray devices, preserve httpgd ────────

.reset_graphics <- function() {
  open_devs <- dev.list()
  if (length(open_devs) == 0) return()
  if (!is.null(.httpgd_dev)) {
    for (d in open_devs) {
      if (d != .httpgd_dev) tryCatch(dev.off(d), error = function(e) NULL)
    }
    if (.httpgd_dev %in% dev.list()) dev.set(.httpgd_dev)
  } else {
    for (d in open_devs) tryCatch(dev.off(d), error = function(e) NULL)
  }
}

# ── Main loop ─────────────────────────────────────────────────────

input <- file("stdin", open = "r", blocking = FALSE)

cat("READY\n", file = stderr())
flush(stderr())

repeat {
  line <- tryCatch(
    readLines(con = input, n = 1, warn = FALSE),
    error = function(e) NULL
  )

  if (is.null(line)) break

  if (length(line) == 0 || !nzchar(line)) {
    Sys.sleep(0.02)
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

    # Branch on job$type, set by the caller:
    #   "plot" + png_path → PNG fallback
    #   "plot" + no png_path → httpgd
    #   anything else → stats (text capture)
    .job_type <- job$type %||% "stats"

    withCallingHandlers({
      if (.job_type == "plot" && !is.null(job$png_path)) {
        # PNG fallback — caller explicitly requested file output.
        #
        # The caller's width and height are CSS pixels: the size of the box
        # the image is shown in. R sizes text in points, and at res = 72 one
        # point is one pixel, which is the scale httpgd draws at. So the
        # device is 72 dpi times a sharpness factor, with the pixel size
        # multiplied by the same factor: the layout is that of a
        # width x height figure and the bitmap is twice as dense.
        #
        # This used to be res = 150 at the caller's pixel size, which laid
        # the figure out as if it were under five inches wide. Every label
        # came out about twice the intended size and a long title ran off
        # the edge.
        .png_scale <- 2L
        png(job$png_path,
            width = as.integer(job$width %||% 600) * .png_scale,
            height = as.integer(job$height %||% 450) * .png_scale,
            res = 72 * .png_scale)
        .result <- .safe_eval(job$code, df)
        if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
        dev.off()
        list(ok = TRUE)
      } else if (.job_type == "plot" && .ensure_httpgd()) {
        # httpgd mode — plot to live device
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

        plot_index <- unigd::ugd_state()$hsize - 1L
        list(ok = TRUE, plot_index = plot_index)
      } else {
        # Stats mode — capture text output, no graphics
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

  .reset_graphics()

  if (is.null(result)) {
    result <- list(ok = FALSE, error = root_error %||% "Unknown R error")
  }

  if (length(warn_msgs) > 0) result$warnings <- paste(warn_msgs, collapse = "\n")
  cat(jsonlite::toJSON(result, auto_unbox = TRUE), "\n", sep = "")
  flush(stdout())

  suppressWarnings(rm(
    df, job, result, warn_msgs, root_error, .job_type,
    .result, .r, .plot_error, plot_index, .output,
    envir = environment()
  ))
  gc()
}
