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
if (requireNamespace("httpgd", quietly = TRUE)) {
  httpgd::hgd(port = 0, token = FALSE, silent = TRUE)
  .httpgd_port <- httpgd::hgd_details()$port
  message(paste0("HTTPGD_PORT:", .httpgd_port))
} else {
  message("R worker: httpgd not available, falling back to PNG")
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

  result <- tryCatch({
    df <- readr::read_csv(job$data_path, show_col_types = FALSE)

    withCallingHandlers({
      if (!is.null(job$png_path) && is.null(.httpgd_port)) {
        # PNG fallback when httpgd not available
        png(job$png_path, width = as.integer(job$width %||% 600),
            height = as.integer(job$height %||% 450), res = 150)
        .result <- eval(parse(text = job$code))
        if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
        dev.off()
        list(ok = TRUE)
      } else if (!is.null(.httpgd_port)) {
        # httpgd mode — execute code, plot goes to httpgd device
        .result <- eval(parse(text = job$code))
        if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
        # dev.cur() is the httpgd device — use hgd_details for authoritative state
        # Small yield so httpgd's Crow thread registers the plot
        Sys.sleep(0.05)
        .hsize <- jsonlite::fromJSON(
          paste0("http://127.0.0.1:", .httpgd_port, "/state"))$hsize
        plot_index <- .hsize - 1L
        list(ok = TRUE, plot_index = plot_index)
      } else {
        # Stats mode — capture text output
        .output <- capture.output(eval(parse(text = job$code)))
        list(ok = TRUE, output = paste(.output, collapse = "\n"))
      }
    }, warning = function(w) {
      warn_msgs <<- c(warn_msgs, conditionMessage(w))
      invokeRestart("muffleWarning")
    })
  }, error = function(e) {
    tryCatch(dev.off(), error = function(x) NULL)
    list(ok = FALSE, error = conditionMessage(e))
  })

  if (length(warn_msgs) > 0) result$warnings <- paste(warn_msgs, collapse = "\n")
  cat(jsonlite::toJSON(result, auto_unbox = TRUE), "\n", sep = "")
  flush(stdout())

  rm(df, job, result, warn_msgs, envir = environment())
  gc()
}
