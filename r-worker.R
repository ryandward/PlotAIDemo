#!/usr/bin/env Rscript
# Persistent R worker — loads libraries once, processes jobs via JSON stdin/stdout.
# Each job is one JSON line: { parquet_path, code, png_path?, width?, height? }
# Each response is one JSON line: { ok, output?, error?, warnings? }

suppressPackageStartupMessages({
  pkgs <- readLines("r-packages.txt")
  pkgs <- pkgs[nzchar(trimws(pkgs))]
  for (p in pkgs) library(p, character.only = TRUE)
})

input <- file("stdin", open = "r")

cat("READY\n", file = stderr())
flush(stderr())

repeat {
  line <- readLines(con = input, n = 1)
  if (length(line) == 0) break  # EOF — parent died

  job <- tryCatch(jsonlite::fromJSON(line), error = function(e) NULL)
  if (is.null(job)) {
    cat(jsonlite::toJSON(list(ok = FALSE, error = "Invalid JSON"), auto_unbox = TRUE), "\n", sep = "")
    flush(stdout())
    next
  }

  result <- tryCatch({
    df <- arrow::read_parquet(job$parquet_path)

    warn_msgs <- character(0)
    withCallingHandlers({
      if (!is.null(job$png_path)) {
        # Render mode — produce a PNG
        png(job$png_path, width = as.integer(job$width %||% 600),
            height = as.integer(job$height %||% 450), res = 150)
        .result <- eval(parse(text = job$code))
        if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
        dev.off()
        list(ok = TRUE)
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
    # Close any open device on error
    tryCatch(dev.off(), error = function(x) NULL)
    list(ok = FALSE, error = conditionMessage(e))
  })

  if (length(warn_msgs) > 0) result$warnings <- paste(warn_msgs, collapse = "\n")
  cat(jsonlite::toJSON(result, auto_unbox = TRUE), "\n", sep = "")
  flush(stdout())

  rm(df, job, result, warn_msgs, envir = environment())
  gc()
}
