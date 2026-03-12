pkgs <- readLines("r-packages.txt")
pkgs <- pkgs[nzchar(trimws(pkgs))]

install.packages(pkgs, repos = "https://packagemanager.posit.co/cran/__linux__/bookworm/latest")

missing <- pkgs[!sapply(pkgs, requireNamespace, quietly = TRUE)]
if (length(missing)) stop("Failed to install: ", paste(missing, collapse = ", "))

cat("All", length(pkgs), "packages installed successfully.\n")
